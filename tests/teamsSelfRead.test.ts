import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  realBriefDataFolders,
  refuseRealProfile,
  runCheck,
  teamsHistoryDiagnoseCheck,
  teamsIdentityCheck,
} from '../scripts/browser-session-check';
import {
  conversationStoreFacts,
  diagnoseTeamsHistory,
  guardHistoryRead,
  historyRequestChange,
  idForm,
  markerWriteKind,
  olderPageLink,
  partChanges,
  queryValueForms,
  redactShape,
  redactionViolations,
  replyRootForms,
  samePosition,
  teamsHistoryDiagnoseGate,
  watchOnlyTrigger,
  BASELINE_ROUNDS,
  BASELINE_WAIT_MS,
  COLD_STORAGE_TYPES,
  DIAGNOSE_FLAG,
  DRIFT_WAIT_MS,
  DIAGNOSE_STEP_FLAG,
  HISTORY_QUERY,
  PAGE_CHAT_SERVICE_MATCH,
  PAGING_PAGE_SIZE,
  STORE_WAIT_ATTEMPTS,
  UNREAD_SETTLE_MS,
  type DiagnoseDeps,
  type StoreFacts,
} from '../scripts/lib/browserSessionCheck/teamsHistoryDiagnose';
import type { RequestCensus } from '../scripts/lib/browserSessionCheck/requestCensus';
import { TeamsConnector } from '../src/connectors/teams/connector';
import { open } from '../src/db';
import { upsertMicrosoftAccount } from '../src/db/microsoft/microsoftAccounts';
import { TeamsStore } from '../src/db/teams/store';
import type { ObservedRequest, RequestChange } from '../src/shared/node/browser-session/observe';
import {
  WorkerGoneError,
  WorkerRequestNotObservableError,
  type ObservedClientRequest,
  type ObservedPageRequest,
  type ObservedWorkerRequest,
  type WorkerArming,
} from '../src/shared/node/browser-session/observeWorker';

const profile = process.env.BRIEF_TEAMS_TEST_PROFILE;
const marker = process.env.BRIEF_TEAMS_LIFECYCLE;
// The history diagnosis is a separate run: with its flag set, the self-message check stays off.
it.skipIf(!profile || process.env.BRIEF_TEAMS_SELF_CHECK !== '1' || !!process.env[DIAGNOSE_FLAG])(
  'checks self-message history without keeping a profile database',
  async () => {
    if (marker !== undefined && !/^[A-F0-9]{8}$/.test(marker)) throw new Error('invalid-test-marker');
    const db = open(':memory:');
    try {
      let turns = 0;
      let selected: string | undefined;
      let heldAccount: string | undefined;
      let revision = -1;
      let stage = 0;
      let verified = false;
      const check = teamsIdentityCheck(async (principal, sample, identity, current) => {
        const { accountKey, address, tenant } = principal;
        heldAccount ??= accountKey;
        if (heldAccount !== accountKey) throw new Error('changed-test-account');
        upsertMicrosoftAccount(
          db,
          { key: accountKey, address, tenantId: tenant, type: 'work', tenantDomain: null },
          [],
          0,
        );
        const store = new TeamsStore(db, accountKey);
        // Accept only a manually labeled self-test or tombstones. Never enter unrelated message text.
        const expected = 'Brief Teams check ' + marker + (stage === 1 ? ' revised' : '');
        const messages = sample.messages.filter((m) =>
          marker ? (selected ? m.id === selected : m.body === expected) : m.deleted,
        );
        if (!messages.length) throw new Error('missing-self-sample');
        if (marker) {
          const m = messages[0]!;
          if (messages.length !== 1 || (stage === 2 ? !m.deleted : m.deleted || m.body !== expected))
            throw new Error('unexpected-self-sample');
          if (turns % 2 === 0 ? m.revision <= revision : m.revision !== revision)
            throw new Error('unexpected-revision');
          selected = m.id;
          revision = m.revision;
        }
        const reader = new TeamsConnector(accountKey, {
          identity,
          current,
          checkpoint: (stream) => store.checkpoint(stream),
          streams: async () => ['self-test'],
          page: async (stream, previous) => ({
            more: false,
            unsupported: 0,
            batch: {
              accountKey,
              stream,
              previous,
              next: String(turns + 1),
              conversations: [{ id: sample.conversation, kind: 'direct', name: 'You' }],
              messages: messages.map((m) => ({ ...m, parent: null, mentions: [], files: [], reactions: [] })),
            },
          }),
        });
        for await (const batch of turns ? reader.watch() : reader.backfill()) store.commit(batch);
        const count = db.prepare('SELECT count(*) FROM teams_messages WHERE payload IS NULL').pluck().get();
        const live = store.history(sample.conversation);
        verified =
          marker && stage !== 2
            ? count === 0 && live.length === 1 && live[0]?.body === expected
            : count === messages.length && live.length === 0;
        if (!verified) throw new Error('tombstone-check-failed');
        turns++;
      });
      for (stage = 0; stage < (marker ? 3 : 1); stage++) {
        if (stage) await new Promise((resolve) => setTimeout(resolve, 35000));
        const code = await runCheck(['--profile', profile!, '--source', 'teams-identity', '--diagnose'], {
          sources: { 'teams-identity': check },
        });
        expect(code).toBe(0);
        expect(turns).toBe((stage + 1) * 2);
        expect(verified).toBe(true);
        process.stdout.write(JSON.stringify({ verified_stage: stage + 1 }) + '\n');
      }
    } finally {
      db.close();
    }
  },
  300000,
);

// import-full-teams-history tasks 1.1 to 1.4: the opt-in history diagnosis, its redaction and its gate.
const TENANT = '3f2a1b4c-5d6e-4f70-8a9b-0c1d2e3f4a5b';
const OBJECT = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const CHAT = '19:AbCdEf0123456789xyzQRS@unq.gbl.spaces';
const CHANNEL = '19:ZyXwVu9876543210abcDEF@thread.tacv2';
const ORIGIN = 'https://teams.cloud.microsoft';
const BASE = `${ORIGIN}/api/chatsvc/emea/v1/users/ME/conversations/`;
const SECRETS = [
  'Quarterly numbers are confidential',
  'jane.doe@contoso.com',
  'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl',
  TENANT,
  'AbCdEf0123456789xyzQRS',
  'ZyXwVu9876543210abcDEF',
  'Jane Doe',
  'syncStateValue0123456789abcdef',
];

describe('Teams history diagnosis redaction', () => {
  const adversarial = {
    tenantId: TENANT,
    messages: [
      {
        id: '1712345678901',
        content: '<p>Quarterly numbers are confidential</p>',
        from: 'jane.doe@contoso.com',
        imdisplayname: 'Jane Doe',
        authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl',
        conversationid: CHAT,
        nested: { deeper: { owner: TENANT, 'jane.doe@contoso.com': { seen: true } } },
      },
    ],
    [TENANT]: 1,
    abcdefab_cdef_abcd_efab_cdefabcdefab: 2,
    'abcdefab-cdef-abcd-efab-cdefabcdefab': 3,
    '1712345678901': { reply: 'x' },
    AbCdEf0123456789xyzQRS: true,
    'Jane Doe': 'name',
    _metadata: { backwardLink: `${BASE}${encodeURIComponent(CHAT)}/messages?syncState=syncStateValue0123456789abcdef` },
  };

  it('keeps field names, types and array lengths and drops every value', () => {
    const shape = redactShape(adversarial);
    const text = JSON.stringify(shape);
    for (const secret of SECRETS) expect(text).not.toContain(secret);
    expect(text).not.toContain('abcdefab-cdef');
    expect(text).not.toContain('1712345678901');
    expect(shape).toMatchObject({ tenantId: 'string', _metadata: { backwardLink: 'string' } });
    expect(text).toContain('array(1)');
    expect(text).toContain('content');
    expect(redactionViolations(shape)).toEqual([]);
  });

  it('rejects a body, an address, a bearer value, a GUID and a long opaque id, and names none of them', () => {
    const cases: unknown[] = [
      { a: 'Quarterly numbers are confidential' },
      { a: 'jane.doe@contoso.com' },
      { a: 'Bearer eyJhbGciOiJIUzI1NiJ9' },
      { a: TENANT },
      { a: '19:AbCdEf0123456789xyzQRS@unq.gbl.spaces' },
      { a: 'AbCdEf0123456789xyzQRS' },
      { [TENANT]: 'string' },
      { nested: [{ deeper: { 'jane.doe@contoso.com': 'string' } }] },
    ];
    for (const value of cases) {
      const violations = redactionViolations(value);
      expect(violations.length).toBeGreaterThan(0);
      for (const secret of SECRETS) expect(violations.join(' ')).not.toContain(secret);
    }
    expect(redactionViolations(adversarial).length).toBeGreaterThanOrEqual(6);
  });

  it('keeps the value form of 4 history query parameters and drops a token-like or address-like value', () => {
    const url = (query: string) => `${BASE}x/messages?${query}`;
    const forms = queryValueForms(
      url(
        'view=msnp24Equivalent|supportsMessageProperties&pageSize=200&startTime=1700000000000' +
          `&syncState=syncStateValue0123456789abcdef&other=${encodeURIComponent('jane.doe@contoso.com')}`,
      ),
    );
    expect(forms).toEqual({
      view: { form: 'literal', value: 'msnp24Equivalent|supportsMessageProperties' },
      pageSize: { form: 'integer', digits: 3 },
      startTime: { form: 'integer', digits: 13 },
      syncState: { form: 'text', length: 30, classes: 'letters,digits' },
    });
    expect(redactionViolations(forms)).toEqual([]);
    const unsafe = [
      'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl',
      'eyJhbGciOiJIUzI1NiJ9',
      'jane.doe@contoso.com',
      'AbCdEf0123456789xyzQRS',
      TENANT,
      'Quarterly numbers are confidential',
      'x'.repeat(81),
    ];
    for (const value of unsafe) {
      const v = encodeURIComponent(value);
      const each = queryValueForms(url(`view=${v}&pageSize=${v}&startTime=${v}&syncState=${v}`));
      expect(each.view).toMatchObject({ form: 'text', length: value.length });
      expect(each.pageSize).toMatchObject({ form: 'text' });
      expect(each.startTime).toMatchObject({ form: 'text' });
      expect(each.syncState).toEqual({ form: 'text', length: value.length, classes: expect.any(String) });
      expect(JSON.stringify(each)).not.toContain(value);
      for (const secret of SECRETS) expect(JSON.stringify(each)).not.toContain(secret);
      expect(redactionViolations(each)).toEqual([]);
    }
  });

  it('gives the form of an id with the opaque part replaced', () => {
    expect(idForm('19:AbCdEf0123456789xyz@thread.v2')).toBe('19:…@thread.v2');
    expect(idForm(CHAT)).toBe('19:…@unq.gbl.spaces');
    expect(idForm(`${CHANNEL};messageid=1712345678901`)).toBe('19:…@thread.tacv2;messageid=#13');
    expect(idForm(`8:orgid:${OBJECT}`)).toBe('8:orgid:…');
    expect(idForm('48:notes')).toBe('48:notes');
    expect(idForm('1712345678901')).toBe('#13');
    expect(idForm('jane.doe@contoso.com')).toBe('<address>');
    expect(idForm(`${BASE}${CHANNEL};messageid=1712345678901`)).toBe('<url>/19:…@thread.tacv2;messageid=#13');
    expect(redactionViolations(['19:…@thread.v2', '19:…@thread.tacv2;messageid=#13', '8:orgid:…', '#13'])).toEqual([]);
  });
});

describe('Teams history diagnosis requests', () => {
  const observed: ObservedRequest = {
    id: 'e:1',
    url: `${BASE}48%3Anotes/messages?view=msnp24Equivalent&pageSize=200&startTime=1&syncState=abc`,
    method: 'GET',
    headerNames: ['authorization', 'x-ms-client-version'],
  };

  it('changes only the conversation path and the page position of the observed GET', () => {
    const { change, removed } = historyRequestChange(observed.url, CHAT);
    expect(change).toEqual({
      path: `/api/chatsvc/emea/v1/users/ME/conversations/${encodeURIComponent(CHAT)}/messages`,
      query: { syncState: null },
    });
    expect(removed).toEqual(['syncState']);
    expect(() => guardHistoryRead(observed, change)).not.toThrow();
    const raw = { ...observed, url: `${BASE}48:notes/messages?pageSize=200` };
    expect(historyRequestChange(raw.url, CHAT).change.path).toBe(
      `/api/chatsvc/emea/v1/users/ME/conversations/${CHAT}/messages`,
    );
  });

  it('refuses every request that is not a GET of a messages path', () => {
    const path = historyRequestChange(observed.url, CHAT).change.path!;
    const refused: Array<[ObservedRequest, RequestChange]> = [
      [observed, { path, method: 'PUT' }],
      [observed, { path: path.replace(/messages$/, 'properties'), query: { name: 'consumptionhorizon' } }],
      [observed, { path, json: { consumptionhorizon: '1;2;3' } }],
      [observed, { path, headers: { 'x-extra': '1' } }],
      [observed, { path, origin: 'https://example.com' }],
      [{ ...observed, method: 'POST' }, { path }],
      [
        { ...observed, url: 'https://example.com/api/chatsvc/emea/v1/users/ME/conversations/48%3Anotes/messages' },
        { path },
      ],
    ];
    for (const [request, change] of refused)
      expect(() => guardHistoryRead(request, change)).toThrow('not-a-history-read');
  });

  it('repeats a chat-service lookup as a messages read of the same root, with the history query', () => {
    const lookup: ObservedRequest = {
      id: 'w:1',
      url: `${BASE}19%3Aperson%40unq.gbl.spaces?view=lookupView`,
      method: 'GET',
      headerNames: ['authorization'],
    };
    const { change, removed, kind } = historyRequestChange(lookup.url, CHAT);
    expect(kind).toBe('lookup');
    expect(change).toEqual({
      path: `/api/chatsvc/emea/v1/users/ME/conversations/${encodeURIComponent(CHAT)}/messages`,
      query: { view: null, ...HISTORY_QUERY },
    });
    expect(removed).toEqual(['view']);
    expect(() => guardHistoryRead(lookup, change)).not.toThrow();
    // A messages request of the client keeps its own query, without the page position.
    expect(historyRequestChange(observed.url, CHAT).kind).toBe('messages');
  });

  it('refuses a lookup under another API root or region, and a target that is not a messages GET', () => {
    const lookup: ObservedRequest = {
      id: 'w:1',
      url: `${BASE}19%3Aperson%40unq.gbl.spaces?view=lookupView`,
      method: 'GET',
      headerNames: ['authorization'],
    };
    const target = historyRequestChange(lookup.url, CHAT).change;
    const refused: Array<[ObservedRequest, RequestChange]> = [
      [{ ...lookup, url: `${ORIGIN}/api/mt/emea/beta/users/ME/conversations/19%3Aperson%40unq.gbl.spaces` }, target],
      [{ ...lookup, url: `${ORIGIN}/api/csa/emea/api/v3/teams/users/me/updates` }, target],
      [{ ...lookup, url: `${ORIGIN}/api/chatsvc/amer/v1/users/ME/conversations/19%3Aperson%40unq.gbl.spaces` }, target],
      [{ ...lookup, method: 'POST' }, target],
      [lookup, { ...target, path: target.path!.replace(/\/messages$/, '/properties') }],
      [lookup, { ...target, path: target.path!.replace('/chatsvc/emea/', '/chatsvc/amer/') }],
    ];
    for (const [request, change] of refused)
      expect(() => guardHistoryRead(request, change)).toThrow('not-a-history-read');
    expect(() => historyRequestChange(refused[0]![0].url, CHAT)).toThrow('not-a-history-read');
  });

  it('repeats a page GET of the user properties as a messages read of the same root, with the client history query', () => {
    // The cold census (2026-12-15): the client's own first page uses these values; the exact page size is assumed.
    expect(HISTORY_QUERY).toEqual({
      view: 'msnp24Equivalent|supportsMessageProperties',
      pageSize: '200',
      startTime: '1',
    });
    const properties: ObservedRequest = {
      id: 'p:1',
      url: `${ORIGIN}/api/chatsvc/emea/v1/users/ME/properties`,
      method: 'GET',
      headerNames: ['authorization'],
    };
    const { change, removed, kind } = historyRequestChange(properties.url, CHAT);
    expect(kind).toBe('properties');
    expect(removed).toEqual([]);
    expect(change).toEqual({
      path: `/api/chatsvc/emea/v1/users/ME/conversations/${encodeURIComponent(CHAT)}/messages`,
      query: { ...HISTORY_QUERY },
    });
    expect(() => guardHistoryRead(properties, change)).not.toThrow();
    // The page observation matches the properties path and a conversation path, and nothing else of the root.
    const pattern = new RegExp(PAGE_CHAT_SERVICE_MATCH.pathPattern, 'i');
    expect(PAGE_CHAT_SERVICE_MATCH.method).toBe('GET');
    expect(pattern.test('/api/chatsvc/emea/v1/users/ME/properties')).toBe(true);
    expect(pattern.test(`/api/chatsvc/emea/v1/users/ME/conversations/${encodeURIComponent(CHAT)}`)).toBe(true);
    expect(pattern.test('/api/chatsvc/emea/v1/users/ME/endpoints')).toBe(false);
    expect(pattern.test('/api/mt/emea/beta/users/ME/properties')).toBe(false);
    const refused: Array<[ObservedRequest, RequestChange]> = [
      [{ ...properties, method: 'POST' }, change],
      [{ ...properties, url: `${ORIGIN}/api/chatsvc/emea/v1/users/ME/propertiesx` }, change],
      [{ ...properties, url: `${ORIGIN}/api/chatsvc/emea/v1/users/ME/properties/extra` }, change],
      [{ ...properties, url: `${ORIGIN}/api/chatsvc/emea/v1/users/ME/endpoints` }, change],
      [{ ...properties, url: 'https://example.com/api/chatsvc/emea/v1/users/ME/properties' }, change],
      [{ ...properties, url: `${ORIGIN}/api/chatsvc/amer/v1/users/ME/properties` }, change],
      [properties, { ...change, path: change.path!.replace(/\/messages$/, '') }],
      [properties, { path: '/api/chatsvc/emea/v1/users/ME/properties', query: {} }],
      [properties, { ...change, method: 'PUT' }],
    ];
    for (const [request, refusedChange] of refused)
      expect(() => guardHistoryRead(request, refusedChange)).toThrow('not-a-history-read');
    expect(() => historyRequestChange(`${ORIGIN}/api/chatsvc/emea/v1/users/ME/endpoints`, CHAT)).toThrow(
      'not-a-history-read',
    );
  });

  it('finds the older-page link of the same conversation in the metadata object', () => {
    const url = `${BASE}${encodeURIComponent(CHAT)}/messages?pageSize=200`;
    const link = `${BASE}${encodeURIComponent(CHAT)}/messages?startTime=1700000000000&syncState=zzz&pageSize=200`;
    const found = olderPageLink(
      { tenantId: TENANT, messages: [], _metadata: { backwardLink: link, syncState: link } },
      url,
    );
    expect(found).toMatchObject({ field: 'backwardLink', metadata: '_metadata' });
    expect('url' in found && found.url.searchParams.get('startTime')).toBe('1700000000000');
    expect(olderPageLink({ messages: [] }, url)).toEqual({ check: 'metadata-object' });
    expect(olderPageLink({ _metadata: { syncState: link } }, url)).toMatchObject({ check: 'older-page-link' });
    const other = `https://example.com/api/chatsvc/emea/v1/users/ME/conversations/${encodeURIComponent(CHAT)}/messages`;
    expect(olderPageLink({ _metadata: { backwardLink: other } }, url)).toMatchObject({
      check: 'older-page-link-origin',
    });
    const foreign = `${BASE}${encodeURIComponent(CHANNEL)}/messages`;
    expect(olderPageLink({ _metadata: { backwardLink: foreign } }, url)).toMatchObject({
      check: 'older-page-link-conversation',
    });
  });

  it('counts only non-GET read-marker requests of the Teams page', () => {
    expect(markerWriteKind('PUT', `${BASE}48%3Anotes/properties?name=consumptionhorizon`)).toBe('self');
    expect(markerWriteKind('PUT', `${BASE}${encodeURIComponent(CHAT)}/properties?name=consumptionhorizon`)).toBe(
      'other',
    );
    expect(markerWriteKind('POST', `${ORIGIN}/api/csa/emea/api/v1/readreceipts`)).toBe('other');
    expect(markerWriteKind('GET', `${BASE}${encodeURIComponent(CHAT)}/properties`)).toBeNull();
    expect(markerWriteKind('POST', `${ORIGIN}/api/chatsvc/emea/v1/users/ME/endpoints`)).toBeNull();
    expect(markerWriteKind('PUT', `https://example.com/conversations/x/properties`)).toBeNull();
  });

  it('describes how a channel reply names its root post, or that no reply came', () => {
    const root = {
      id: '1700000000000',
      conversationid: CHANNEL,
      conversationLink: `${BASE}${CHANNEL};messageid=1700000000000`,
    };
    const reply = {
      id: '1700000000500',
      conversationid: CHANNEL,
      conversationLink: `${BASE}${CHANNEL};messageid=1700000000000`,
    };
    const forms = replyRootForms({ messages: [root, reply] });
    expect(forms.replies).toBe(1);
    expect(forms.fields).toContainEqual({
      field: 'conversationLink',
      type: 'string',
      forms: ['<url>/19:…@thread.tacv2;messageid=#13'],
      ownId: 1,
      otherIdInPage: 1,
      none: 0,
    });
    expect(replyRootForms({ messages: [root] }).replies).toBe(0);
    expect(redactionViolations(forms)).toEqual([]);
  });

  it('compares an unread position by field and digest', () => {
    const a = [{ path: 'properties.consumptionhorizon', type: 'string', digest: 'aa' }];
    expect(samePosition(a, [{ ...a[0]! }])).toBe(true);
    expect(samePosition(a, [{ ...a[0]!, digest: 'bb' }])).toBe(false);
    expect(samePosition(a, [])).toBe(false);
    expect(samePosition([], [])).toBe(false);
  });
});

describe('Teams history diagnosis conversation store', () => {
  const actor = `8:orgid:${OBJECT}`;
  const other = `${ORIGIN}/v1/users/ME/contacts/8:orgid:b0b0b0b0-0000-4000-8000-000000000000`;
  const mine = `${ORIGIN}/v1/users/ME/contacts/${actor}`;
  const chat = (id: string, last: number, horizon: number, from = other, tenant = TENANT) => ({
    id,
    type: 'Chat',
    threadProperties: { tenantid: tenant },
    members: [{ id: actor }],
    lastMessage: { id: String(last), from, composetime: new Date(last).toISOString() },
    properties: { consumptionhorizon: `${horizon};${horizon + 1};123` },
  });
  function install(rows: Array<{ id: string }>) {
    const name = `Teams:conversation-manager:react-web-client:${TENANT}:${OBJECT}:conversations`;
    const sorted = [...rows].sort((a, b) => a.id.localeCompare(b.id));
    const answer = <T>(result: T) => {
      const request = { result, onsuccess: () => undefined, onerror: () => undefined };
      setTimeout(() => request.onsuccess());
      return request;
    };
    const slice = (range: { after: string } | null) => sorted.filter((r) => !range || r.id > range.after).slice(0, 200);
    vi.stubGlobal('location', { origin: ORIGIN });
    vi.stubGlobal('IDBKeyRange', { lowerBound: (after: string) => ({ after }) });
    vi.stubGlobal('indexedDB', {
      databases: async () => [{ name }, { name: 'Teams:other' }],
      open: () => {
        const request = {
          result: {
            close: () => undefined,
            transaction: () => ({
              objectStore: () => ({
                getAll: (range: { after: string } | null) => answer(slice(range)),
                getAllKeys: (range: { after: string } | null) => answer(slice(range).map((r) => r.id)),
              }),
            }),
          },
          onsuccess: () => undefined,
          onerror: () => undefined,
          onupgradeneeded: () => undefined,
          transaction: null,
        };
        setTimeout(() => request.onsuccess());
        return request;
      },
    });
  }
  const rows = [
    { id: '48:notes', type: 'Chat', threadProperties: { tenantid: TENANT }, members: [{ id: actor }] },
    chat('19:read@thread.v2', 1_700_000_005_000, 1_700_000_005_000),
    chat('19:older-unread@thread.v2', 1_700_000_003_000, 1_700_000_001_000),
    chat('19:newest-unread@thread.v2', 1_700_000_009_000, 1_700_000_002_000),
    chat('19:own-last@thread.v2', 1_700_000_010_000, 1_700_000_001_000, mine),
    chat('19:foreign-tenant@thread.v2', 1_700_000_011_000, 1_700_000_001_000, other, OBJECT),
    {
      id: '19:channel@thread.tacv2',
      type: 'Topic',
      teamId: '19:team@thread.tacv2',
      threadProperties: { tenantid: TENANT },
      lastMessage: { id: '1700000008000', composetime: new Date(1_700_000_008_000).toISOString() },
      properties: { consumptionhorizon: '1;2;3' },
    },
  ];

  it('chooses the newest chat with unread messages and the newest channel, and returns digests only', async () => {
    install(rows);
    try {
      const facts = await conversationStoreFacts({ tenant: TENANT, objectId: OBJECT, ids: null });
      expect(facts).toMatchObject({
        chats: 4,
        channels: 1,
        unreadChats: 2,
        readChats: 1,
        unknownChats: 1,
        chat: '19:newest-unread@thread.v2',
        channel: '19:channel@thread.tacv2',
        fieldPaths: [{ path: 'properties.consumptionhorizon', type: 'string', count: 5 }],
      });
      // The other unread chat is a control: its fields are read too, and it is never read.
      expect(facts.controls).toEqual({ chats: ['19:older-unread@thread.v2'], channels: [] });
      expect(Object.keys(facts.picks).sort()).toEqual([
        '19:channel@thread.tacv2',
        '19:newest-unread@thread.v2',
        '19:older-unread@thread.v2',
      ]);
      const [field] = facts.picks['19:newest-unread@thread.v2']!;
      expect(field).toMatchObject({ path: 'properties.consumptionhorizon', type: 'string' });
      expect(field!.digest).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(facts)).not.toContain('1700000002000');
      const again = await conversationStoreFacts({
        tenant: TENANT,
        objectId: OBJECT,
        ids: ['19:newest-unread@thread.v2'],
      });
      expect(again.chat).toBeNull();
      expect(samePosition(facts.picks['19:newest-unread@thread.v2']!, again.picks['19:newest-unread@thread.v2']!)).toBe(
        true,
      );
      install(
        rows.map((r) => (r.id === '19:newest-unread@thread.v2' ? chat(r.id, 1_700_000_009_000, 1_700_000_009_000) : r)),
      );
      const read = await conversationStoreFacts({
        tenant: TENANT,
        objectId: OBJECT,
        ids: ['19:newest-unread@thread.v2'],
      });
      expect(samePosition(facts.picks['19:newest-unread@thread.v2']!, read.picks['19:newest-unread@thread.v2']!)).toBe(
        false,
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('prefers an unread chat whose last message sequence is above the minimum message count', async () => {
    const deep = chat('19:older-unread@thread.v2', 1_700_000_003_000, 1_700_000_001_000);
    install(
      rows.map((r) => (r.id === deep.id ? { ...deep, lastMessage: { ...deep.lastMessage, sequenceId: '12' } } : r)),
    );
    try {
      // Every chat is active in the last day: no chat is quiet.
      const now = 1_700_000_010_000;
      const facts = await conversationStoreFacts({ tenant: TENANT, objectId: OBJECT, ids: null, minMessages: 5, now });
      expect(facts).toMatchObject({ chat: deep.id, chatBasis: 'sequence', chatAgeDays: 0, unreadChats: 2 });
      expect(Object.keys(facts.picks).sort()).toEqual([
        '19:channel@thread.tacv2',
        '19:newest-unread@thread.v2',
        deep.id,
      ]);
      const plain = await conversationStoreFacts({ tenant: TENANT, objectId: OBJECT, ids: null, now });
      expect(plain).toMatchObject({ chat: '19:newest-unread@thread.v2', chatBasis: 'recent' });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('prefers a quiet unread chat, names up to 8 control chats and 3 control channels, and returns forms only', async () => {
    const day = 86_400_000;
    const now = 1_700_000_009_000 + 3 * day;
    const deep = chat('19:older-unread@thread.v2', 1_700_000_003_000, 1_700_000_001_000);
    const recent = chat('19:recent-deep@thread.v2', now - 3_600_000, now - 7_200_000);
    install([
      ...rows.map((r) => (r.id === deep.id ? { ...deep, lastMessage: { ...deep.lastMessage, sequenceId: 12 } } : r)),
      { ...recent, lastMessage: { ...recent.lastMessage, sequenceId: 20 } },
      {
        id: '19:channel-two@thread.tacv2',
        type: 'Topic',
        teamId: '19:team@thread.tacv2',
        threadProperties: { tenantid: TENANT },
        lastMessage: { id: '1700000004000', composetime: new Date(1_700_000_004_000).toISOString() },
        properties: { consumptionhorizon: '4;5;6' },
      },
    ]);
    try {
      const facts = await conversationStoreFacts({ tenant: TENANT, objectId: OBJECT, ids: null, minMessages: 5, now });
      expect(facts).toMatchObject({
        chat: deep.id,
        chatBasis: 'quiet-sequence',
        chatAgeDays: 3,
        channel: '19:channel@thread.tacv2',
        channelBasis: 'recent',
        channelAgeDays: 3,
        controls: {
          chats: ['19:recent-deep@thread.v2', '19:newest-unread@thread.v2'],
          channels: ['19:channel-two@thread.tacv2'],
        },
      });
      const chosen = [deep.id, '19:channel@thread.tacv2', ...facts.controls!.chats, ...facts.controls!.channels].sort();
      expect(Object.keys(facts.picks).sort()).toEqual(chosen);
      expect(Object.keys(facts.lastMessages ?? {}).sort()).toEqual(chosen);
      for (const digest of Object.values(facts.lastMessages ?? {})) expect(digest).toMatch(/^[0-9a-f]{64}$/);
      const [field] = facts.picks['19:newest-unread@thread.v2']!;
      expect(field!.parts?.map((p) => p.form)).toEqual([
        { form: 'integer', digits: 13 },
        { form: 'integer', digits: 13 },
        { form: 'integer', digits: 3 },
      ]);
      for (const part of field!.parts ?? []) expect(part.digest).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(facts)).not.toContain('1700000002000');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('records a part-wise change of an unread position as part counts and forms, never a value', async () => {
    const id = '19:adversarial@thread.v2';
    const position = (time: string, address: string) => ({
      ...chat(id, 1_700_000_009_000, 1_700_000_002_000),
      properties: { consumptionhorizon: `${time};19:abc123def456ghi789@thread.v2;${address}` },
    });
    const read = async (time: string, address: string) => {
      install([position(time, address)]);
      try {
        return (await conversationStoreFacts({ tenant: TENANT, objectId: OBJECT, ids: [id] })).picks[id]![0]!;
      } finally {
        vi.unstubAllGlobals();
      }
    };
    const before = await read('2026-12-14T09:30:00.000Z', 'jane.doe@example.com');
    const after = await read('2026-12-14T09:31:00.000Z', 'john.roe@example.org');
    const record = partChanges(before, after);
    const time = { form: 'text', length: 24, classes: 'letters,digits,symbols' };
    const address = { form: 'text', length: 20, classes: 'letters,symbols' };
    expect(record).toEqual({
      before: 3,
      after: 3,
      parts: [
        { changed: true, before: time, after: time },
        {
          changed: false,
          before: { form: 'text', length: 31, classes: 'letters,digits,symbols' },
          after: { form: 'text', length: 31, classes: 'letters,digits,symbols' },
        },
        { changed: true, before: address, after: address },
      ],
    });
    const text = JSON.stringify([before, after, record]);
    for (const raw of ['09:30', '09:31', 'abc123', 'jane', 'john', 'example']) expect(text).not.toContain(raw);
    expect(redactionViolations(record)).toEqual([]);
    // 1 part more after the change.
    expect(partChanges(before, { ...after, parts: [...after.parts!, after.parts![0]!] })).toMatchObject({
      before: 3,
      after: 4,
      parts: [{ changed: true }, { changed: false }, { changed: true }, { changed: true, before: null, after: time }],
    });
    const { parts: _parts, ...noParts } = before;
    expect(partChanges(noParts, after)).toBeNull();
  });
});

describe('Teams history diagnosis run', () => {
  const now = Date.parse('2026-12-14T00:00:00Z');
  const day = 86400000;
  const message = (conversation: string, at: number, extra: Record<string, unknown> = {}) => ({
    id: String(at),
    conversationid: conversation,
    from: `${ORIGIN}/v1/users/ME/contacts/8:orgid:${OBJECT}`,
    imdisplayname: 'Jane Doe',
    messagetype: 'Text',
    content: 'Quarterly numbers are confidential',
    version: String(at),
    composetime: new Date(at).toISOString(),
    ...extra,
  });
  const page = (conversation: string, times: number[], older?: string) => ({
    tenantId: TENANT,
    messages: times.map((t) => message(conversation, t)),
    _metadata: older
      ? { backwardLink: older, syncState: `${BASE}x/messages?syncState=syncStateValue0123456789abcdef` }
      : {},
  });
  // The fake worker session: the Teams client's dedicated worker sent the observed request.
  const observed: ObservedWorkerRequest = {
    context: 'dedicated-worker',
    id: 'w1:1',
    url: `${BASE}48%3Anotes/messages?view=msnp24Equivalent&pageSize=200&startTime=1&syncState=syncStateValue0123456789abcdef`,
    method: 'GET',
    headerNames: ['authorization', 'behavioroverride', 'x-ms-client-version'],
    worker: { id: 'w1', url: `${ORIGIN}/v2/worker/5f3a9c1e7b2d.js`, armedAtStart: true, requestsBeforeArm: 0 },
  };
  const stats = { started: 7, armedAtStart: 7, armedLate: 0, notArmed: 0, alive: 2 };
  const reach = { workers: 0, read: 0, withRecords: 0, recorded: 0, unrecorded: 0, timelineFull: 0 };
  const arming: WorkerArming = {
    notArmedAtStart: { 'trusted-types-refused': 2, unrecorded: 1 },
    createdBy: { page: 6, subframe: 0, worker: 0, unrecorded: 1 },
    observers: { atStart: { ...reach, workers: 4, read: 4 }, late: { ...reach, workers: 3, read: 2, unrecorded: 5 } },
  };
  const chatPath = `${BASE}${encodeURIComponent(CHAT)}/messages`;
  const olderLink = `${chatPath}?startTime=1700000000000&pageSize=200&syncState=syncStateValue0123456789abcdef`;

  function fake(
    o: {
      selfAnswer?: unknown;
      changeChat?: boolean;
      markerWrite?: boolean;
      /** The source of the read-marker write: the page and its dedicated workers, or another worker. */
      markerSource?: string;
      /** How many calls end with the worker gone before one succeeds. */
      gone?: number;
    } = {},
  ) {
    const calls: Array<{ path: string; change: RequestChange; context: string; worker: string | null }> = [];
    let gone = o.gone ?? 0;
    let observations = 0;
    let reads = 0;
    const fields = (digest: string) => [{ path: 'properties.consumptionhorizon', type: 'string', digest }];
    const deps: DiagnoseDeps = {
      now: () => now,
      observe: async (): Promise<ObservedClientRequest> => {
        observations++;
        return observations === 1
          ? observed
          : { ...observed, id: `w${observations}:1`, worker: { ...observed.worker, id: `w${observations}` } };
      },
      identity: async () => true,
      markerWrites: () => {
        const other = o.markerWrite && calls.length >= 2 ? 1 : 0;
        return { self: 0, other, sources: other ? { [o.markerSource ?? 'page-or-dedicated-worker']: 1 } : {} };
      },
      workers: () => stats,
      workerArming: async () => arming,
      // The settle wait of the unread comparison: no timer in the test.
      wait: async () => undefined,
      call: async (request, change) => {
        guardHistoryRead(request, change);
        if (gone > 0) {
          gone--;
          throw new WorkerGoneError();
        }
        const conversation = decodeURIComponent(change.path!.split('/').at(-2)!);
        calls.push({
          path: change.path!,
          change,
          context: request.context,
          worker: request.context === 'dedicated-worker' ? request.worker.id : null,
        });
        if (conversation === '48:notes')
          return { status: 200, json: o.selfAnswer ?? page('48:notes', [now - day]), text: null };
        // The older page: the link's own start time. A first page has none, or the client's `startTime=1`.
        if (conversation === CHAT && (change.query?.startTime ?? '1') !== '1')
          return { status: 200, json: page(CHAT, [now - 40 * day, now - 30 * day]), text: null };
        if (conversation === CHAT)
          return { status: 200, json: page(CHAT, [now - 2 * day, now - day], olderLink), text: null };
        return {
          status: 200,
          json: {
            tenantId: TENANT,
            messages: [
              message(CHANNEL, now - 3 * day, { conversationLink: `${BASE}${CHANNEL};messageid=${now - 3 * day}` }),
              message(CHANNEL, now - 2 * day, { conversationLink: `${BASE}${CHANNEL};messageid=${now - 3 * day}` }),
            ],
            _metadata: {},
          },
          text: null,
        };
      },
      store: async (ids): Promise<StoreFacts> => {
        reads++;
        const changed = o.changeChat && reads > 1;
        return {
          chats: 3,
          channels: 1,
          unreadChats: 1,
          readChats: 1,
          unknownChats: 1,
          selfChat: true,
          fieldPaths: [{ path: 'properties.consumptionhorizon', type: 'string', count: 4 }],
          chat: ids ? null : CHAT,
          channel: ids ? null : CHANNEL,
          picks: { [CHAT]: fields(changed ? 'bb' : 'aa'), [CHANNEL]: fields('cc') },
        };
      },
    };
    return { deps, calls, observations: () => observations };
  }

  it('reads the self-chat, one unread chat and its older page, and one channel, with GET requests only', async () => {
    const { deps, calls } = fake();
    const report = await diagnoseTeamsHistory(deps, TENANT);
    expect(report.stoppedAt).toBeNull();
    expect(calls.map((c) => decodeURIComponent(c.path.split('/').at(-2)!))).toEqual(['48:notes', CHAT, CHAT, CHANNEL]);
    expect(report.observed).toMatchObject({
      method: 'GET',
      kind: 'messages',
      queryNames: ['pageSize', 'startTime', 'syncState', 'view'],
      headerNames: ['authorization', 'behavioroverride', 'x-ms-client-version'],
    });
    expect(report.historyQuery).toEqual({ source: 'observed', names: ['pageSize', 'startTime', 'view'] });
    // The client's own history request: the value forms of its 4 query parameters, never the page position's value.
    expect(report.observed?.valueForms).toEqual({
      view: { form: 'literal', value: 'msnp24Equivalent' },
      pageSize: { form: 'integer', digits: 3 },
      startTime: { form: 'integer', digits: 1 },
      syncState: { form: 'text', length: 30, classes: 'letters,digits' },
    });
    expect(report.self).toMatchObject({ status: 200, messageCount: 1, metadataName: '_metadata' });
    expect(report.chat).toMatchObject({
      conversationForm: '19:…@unq.gbl.spaces',
      first: { status: 200, count: 2, oldestAgeDays: 2 },
      olderLink: { field: 'backwardLink', queryNames: ['pageSize', 'startTime', 'syncState'] },
      older: { status: 200, count: 2, oldestAgeDays: 40 },
      overlap: false,
    });
    expect(report.unread).toEqual({
      fields: [{ path: 'properties.consumptionhorizon', type: 'string' }],
      unchanged: true,
    });
    expect(report.channel).toMatchObject({ found: true, status: 200, replies: 1, unreadUnchanged: true });
    // Every request ran in the worker that sent the observed request.
    expect(calls.every((c) => c.context === 'dedicated-worker' && c.worker === 'w1')).toBe(true);
    expect(report.requests.every((r) => r.context === 'dedicated-worker')).toBe(true);
    const text = JSON.stringify(report);
    for (const secret of SECRETS) expect(text).not.toContain(secret);
    expect(redactionViolations(report)).toEqual([]);
  });

  it('observes a chat-service lookup and reads history in its worker with the history query', async () => {
    const { deps, calls } = fake();
    const lookup: ObservedWorkerRequest = { ...observed, url: `${BASE}19%3Aperson%40unq.gbl.spaces?view=lookupView` };
    deps.observe = async () => lookup;
    const report = await diagnoseTeamsHistory(deps, TENANT);
    expect(report.stoppedAt).toBeNull();
    expect(report.observed).toMatchObject({
      kind: 'lookup',
      queryNames: ['view'],
      conversationForm: '19:…@unq.gbl.spaces',
    });
    expect(report.historyQuery).toEqual({ source: 'client', values: HISTORY_QUERY, assumed: ['pageSize'] });
    expect(report.observed?.valueForms).toBeUndefined();
    expect(calls.map((c) => decodeURIComponent(c.path.split('/').at(-2)!))).toEqual(['48:notes', CHAT, CHAT, CHANNEL]);
    expect(calls[0]!.change.query).toEqual({ view: null, ...HISTORY_QUERY });
    expect(calls.every((c) => c.context === 'dedicated-worker' && c.worker === 'w1')).toBe(true);
    // Each answer: its status and whether it matched the history envelope.
    expect(report.requests.map((r) => [r.status, r.envelope])).toEqual([
      [200, true],
      [200, true],
      [200, true],
      [200, true],
    ]);
    expect(redactionViolations(report)).toEqual([]);
  });

  it('stops at the first unexpected shape and names the check', async () => {
    const { deps, calls } = fake({ selfAnswer: { messages: [] } });
    const store = vi.spyOn(deps, 'store');
    const report = await diagnoseTeamsHistory(deps, TENANT);
    expect(report.stoppedAt).toBe('self-envelope');
    expect(report.requests).toEqual([
      { method: 'GET', path: expect.any(String), status: 200, envelope: false, context: 'dedicated-worker' },
    ]);
    expect(calls).toHaveLength(1);
    expect(store).not.toHaveBeenCalled();
    expect(redactionViolations(report)).toEqual([]);
  });

  it('stops before the channel when the unread position of the chat changed', async () => {
    const { deps, calls } = fake({ changeChat: true });
    const report = await diagnoseTeamsHistory(deps, TENANT);
    expect(report.stoppedAt).toBe('unread-position-changed');
    expect(report.unread).toMatchObject({ unchanged: false });
    expect(calls.map((c) => decodeURIComponent(c.path.split('/').at(-2)!))).not.toContain(CHANNEL);
  });

  it('stops when the Teams page or its dedicated worker sends a read-marker request for another conversation', async () => {
    const { deps, calls } = fake({ markerWrite: true });
    const report = await diagnoseTeamsHistory(deps, TENANT);
    expect(report.stoppedAt).toBe('read-marker-write');
    expect(report.markerWrites).toEqual({ self: 0, other: 1, sources: { 'page-or-dedicated-worker': 1 } });
    expect(calls.length).toBeLessThan(4);
  });

  it('stops when a shared or service worker sends a read-marker request for another conversation', async () => {
    const { deps, calls } = fake({ markerWrite: true, markerSource: 'shared-worker' });
    const report = await diagnoseTeamsHistory(deps, TENANT);
    expect(report.stoppedAt).toBe('read-marker-write');
    expect(report.markerWrites?.sources).toEqual({ 'shared-worker': 1 });
    expect(calls.length).toBeLessThan(4);
  });

  it('records the context of the observed request, whether the observer came first, and the worker count', async () => {
    const { deps } = fake();
    const report = await diagnoseTeamsHistory(deps, TENANT);
    expect(report.observed).toMatchObject({
      context: 'dedicated-worker',
      worker: { path: '/v2/worker/<id>', armedAtStart: true, requestsBeforeArm: 0, observerBeforeFirstRequest: true },
    });
    expect(report.workers).toEqual(stats);
    // Why each worker was not armed at start, who started it, and what the late observers missed.
    expect(report.workerArming).toEqual(arming);
    expect(redactionViolations(report)).toEqual([]);
  });

  it('observes again when the worker ended, at most twice, and never sends from the page', async () => {
    const once = fake({ gone: 1 });
    const report = await diagnoseTeamsHistory(once.deps, TENANT);
    expect(report.stoppedAt).toBeNull();
    expect(once.observations()).toBe(2);
    expect(report.reobserved).toBe(1);
    expect(once.calls.every((c) => c.context === 'dedicated-worker' && c.worker === 'w2')).toBe(true);

    const always = fake({ gone: 99 });
    const stopped = await diagnoseTeamsHistory(always.deps, TENANT);
    expect(stopped.stoppedAt).toBe('self-call');
    expect(stopped.failureReason).toBe('worker-gone');
    expect(always.observations()).toBe(3);
    expect(always.calls).toHaveLength(0);
  });

  it('names the reason when the browser sent the history request and no observer in its worker saw it', async () => {
    const { deps, calls } = fake();
    deps.observe = async () => {
      throw new WorkerRequestNotObservableError();
    };
    deps.observeWindow = async () => ({ triggerStage: 'done', pageCalls: 45 });
    const report = await diagnoseTeamsHistory(deps, TENANT);
    expect(report.stoppedAt).toBe('observe-history-request');
    expect(report.errorName).toBe('WorkerRequestNotObservableError');
    expect(report.failureReason).toBe('worker-request-not-observable');
    expect(report.workers).toEqual(stats);
    expect(calls).toHaveLength(0);
  });

  it('reads from the page only when the page itself sent the history request', async () => {
    const { deps, calls } = fake();
    const { worker: _worker, ...request } = observed;
    deps.observe = async () => ({ ...request, context: 'page' });
    const report = await diagnoseTeamsHistory(deps, TENANT);
    expect(report.stoppedAt).toBeNull();
    expect(report.observed).toMatchObject({ context: 'page' });
    expect(report.observed?.worker).toBeUndefined();
    expect(calls.every((c) => c.context === 'page')).toBe(true);
  });

  const census: RequestCensus = {
    step: 'request-census',
    trigger: 'reload-and-open-self-chat',
    triggerStage: 'done',
    settleMs: 20000,
    observation: { pageTarget: 'cdp', serviceWorkers: 'playwright', sharedWorkers: 'none-found' },
    requests: 3,
    groups: [],
    moreGroups: 0,
    unsafeGroups: 0,
    messages: [],
    workers: { dedicatedAtEnd: 1, dedicatedStarted: 1, shared: 0, service: 1 },
    properties: { page: 0, dedicatedWorker: 0, other: 0, loadMark: 'document', firstPageSecondsAfterLoad: null },
    pagePatch: {
      armedBeforeTrigger: true,
      observerInDocument: true,
      fetchPatched: true,
      xhrPatched: true,
      pageCalls: 4,
    },
  };
  const timeout = () => {
    const error = new Error('locator.waitFor: Timeout 10000ms exceeded');
    error.name = 'TimeoutError';
    return error;
  };

  it('records the trigger stage and the page calls of a failed observation, then runs the census and sends nothing', async () => {
    const { deps, calls } = fake();
    const call = vi.spyOn(deps, 'call');
    deps.observe = async () => {
      throw timeout();
    };
    deps.observeWindow = async () => ({ triggerStage: 'self-chat-open-wait', pageCalls: 37 });
    const run = vi.fn(async () => census);
    deps.census = run;
    const report = await diagnoseTeamsHistory(deps, TENANT);
    expect(report.stoppedAt).toBe('observe-history-request');
    expect(report.errorName).toBe('TimeoutError');
    expect(report.observeWindow).toEqual({ triggerStage: 'self-chat-open-wait', triggerDone: false, pageCalls: 37 });
    expect(run).toHaveBeenCalledTimes(1);
    expect(report.census).toEqual(census);
    expect(call).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
    expect(report.requests).toEqual([]);
    expect(redactionViolations(report)).toEqual([]);
  });

  it('separates an observer that saw page calls but none matched from a trigger that did not finish', async () => {
    const { deps } = fake();
    deps.observe = async () => {
      throw new Error('the expected request was not observed in time');
    };
    deps.observeWindow = async () => ({ triggerStage: 'done', pageCalls: 0 });
    const report = await diagnoseTeamsHistory(deps, TENANT);
    expect(report.stoppedAt).toBe('observe-history-request');
    expect(report.observeWindow).toEqual({ triggerStage: 'done', triggerDone: true, pageCalls: 0 });
    expect(report.census).toBeUndefined();
  });

  it('runs the census alone when asked, without observing or calling', async () => {
    const { deps, calls } = fake();
    const observe = vi.spyOn(deps, 'observe');
    const call = vi.spyOn(deps, 'call');
    const run = vi.fn(async () => census);
    deps.census = run;
    const report = await diagnoseTeamsHistory(deps, TENANT, { only: 'request-census' });
    expect(report).toEqual({
      version: 1,
      stoppedAt: null,
      requests: [],
      census,
      markerWrites: { self: 0, other: 0, sources: {} },
      workers: stats,
      workerArming: arming,
    });
    expect(observe).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  it('clears the Teams client stores, then runs the census, and sends nothing in the cold census', async () => {
    const { deps, calls } = fake();
    const observe = vi.spyOn(deps, 'observe');
    const call = vi.spyOn(deps, 'call');
    const order: string[] = [];
    deps.clearStores = vi.fn(async () => {
      order.push('clear');
      return [...COLD_STORAGE_TYPES];
    });
    deps.census = vi.fn(async () => {
      order.push('census');
      return census;
    });
    const report = await diagnoseTeamsHistory(deps, TENANT, { only: 'cold-census' });
    expect(order).toEqual(['clear', 'census']);
    expect(report.stoppedAt).toBeNull();
    expect(report.cold).toEqual({ cleared: ['indexeddb', 'cache_storage', 'service_workers'] });
    expect(report.census).toEqual(census);
    expect(observe).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
    expect(redactionViolations(report)).toEqual([]);
  });

  it('clears the stores, then runs the census, and sends nothing in the cold census with no self-chat step', async () => {
    const { deps, calls } = fake();
    const observe = vi.spyOn(deps, 'observe');
    const call = vi.spyOn(deps, 'call');
    const observePage = vi.fn(deps.observePage ?? (async () => Promise.reject(new Error('unused'))));
    deps.observePage = observePage;
    const store = vi.spyOn(deps, 'store');
    const order: string[] = [];
    deps.clearStores = vi.fn(async () => {
      order.push('clear');
      return [...COLD_STORAGE_TYPES];
    });
    const measured: RequestCensus = {
      ...census,
      trigger: 'reload-no-self-chat',
      triggerStage: 'done',
      properties: { page: 1, dedicatedWorker: 1, other: 0, loadMark: 'document', firstPageSecondsAfterLoad: 4.2 },
    };
    deps.census = vi.fn(async () => {
      order.push('census');
      return measured;
    });
    const report = await diagnoseTeamsHistory(deps, TENANT, { only: 'cold-census-no-chat' });
    expect(order).toEqual(['clear', 'census']);
    expect(report.stoppedAt).toBeNull();
    expect(report.cold).toEqual({ cleared: ['indexeddb', 'cache_storage', 'service_workers'] });
    expect(report.census).toEqual(measured);
    expect(report.requests).toEqual([]);
    expect(observe).not.toHaveBeenCalled();
    expect(observePage).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
    expect(store).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
    expect(redactionViolations(report)).toEqual([]);
  });

  it('loads the Teams member page only in the trigger of the cold census with no self-chat step', async () => {
    const identity = vi.fn(async () => null);
    const close = vi.fn(async () => undefined);
    const open = vi.fn(async () => ({ identity, close }));
    const selfChat = vi.fn(async () => true);
    const trigger = watchOnlyTrigger(open);
    const stage = { name: 'not-started' };
    await trigger.run(stage);
    expect(open).toHaveBeenCalledOnce();
    expect(stage.name).toBe('done');
    // No identity check (it opens the account menu), no self-chat, no click.
    expect(identity).not.toHaveBeenCalled();
    expect(selfChat).not.toHaveBeenCalled();
    await trigger.close();
    expect(close).toHaveBeenCalledOnce();
    // A second run closes the member page of the first.
    await trigger.run(stage);
    await trigger.run(stage);
    expect(close).toHaveBeenCalledTimes(2);
  });

  it('runs no census in the cold census when the stores could not be cleared', async () => {
    const { deps } = fake();
    deps.clearStores = async () => {
      throw new TypeError('Storage.clearDataForOrigin failed for jane.doe@contoso.com');
    };
    const run = vi.fn(async () => census);
    deps.census = run;
    const report = await diagnoseTeamsHistory(deps, TENANT, { only: 'cold-census' });
    expect(report.stoppedAt).toBe('cold-clear');
    expect(report.errorName).toBe('TypeError');
    expect(run).not.toHaveBeenCalled();
    expect(JSON.stringify(report)).not.toContain('jane.doe');
    const missing = fake();
    delete missing.deps.clearStores;
    missing.deps.census = run;
    expect((await diagnoseTeamsHistory(missing.deps, TENANT, { only: 'cold-census' })).stoppedAt).toBe('cold-clear');
    expect(run).not.toHaveBeenCalled();
  });

  it('records a census failure by its class name only', async () => {
    const { deps } = fake();
    deps.census = async () => {
      const error = new TypeError('cannot read jane.doe@contoso.com');
      throw error;
    };
    const report = await diagnoseTeamsHistory(deps, TENANT, { only: 'request-census' });
    expect(report.stoppedAt).toBe('request-census');
    expect(report.census).toEqual({ failed: 'TypeError' });
    expect(JSON.stringify(report)).not.toContain('jane.doe');
  });

  // The `cold-page-read` step: the page itself sends `GET …/users/ME/properties` after a cold load (cold census,
  // 2026-12-15). The run repeats it in the page as messages reads, and never uses the worker route.
  const conversationOf = (c: { path: string }) => decodeURIComponent(c.path.split('/').at(-2)!);
  const CONTROLS = ['19:control-a@thread.v2', '19:control-b@thread.v2', '19:control-channel@thread.tacv2'];
  /** A digest of `;`-joined part digests, as `conversationStoreFacts` makes them; every part is a 13-digit integer. */
  const positionField = (value: string) => ({
    path: 'properties.consumptionhorizon',
    type: 'string',
    digest: value,
    parts: value.split(';').map((digest) => ({ digest, form: { form: 'integer' as const, digits: 13 } })),
  });
  function coldPage(o: { notReady?: number; controls?: string[] } = {}) {
    const f = fake();
    const order: string[] = [];
    const controls = o.controls ?? [];
    // The unread positions and the last messages in the store, by conversation. A test changes them on its events.
    const positions: Record<string, string> = { [CHAT]: 'a1;b1;c1', [CHANNEL]: 'c1;c2;c3' };
    const lasts: Record<string, string> = { [CHAT]: 'm1', [CHANNEL]: 'm2' };
    for (const id of controls) {
      positions[id] = 'd1;d2;d3';
      lasts[id] = 'm3';
    }
    f.deps.store = async (ids): Promise<StoreFacts> => {
      const chosen = ids ?? [CHAT, CHANNEL, ...controls];
      return {
        chats: 3,
        channels: 1,
        unreadChats: 1 + controls.length,
        readChats: 1,
        unknownChats: 1,
        selfChat: true,
        fieldPaths: [{ path: 'properties.consumptionhorizon', type: 'string', count: 4 }],
        chat: ids ? null : CHAT,
        channel: ids ? null : CHANNEL,
        chatBasis: ids ? null : 'quiet-sequence',
        chatAgeDays: ids ? null : 3,
        channelBasis: ids ? null : 'recent',
        channelAgeDays: ids ? null : 0,
        controls: ids
          ? { chats: [], channels: [] }
          : {
              chats: controls.filter((id) => !id.endsWith('tacv2')),
              channels: controls.filter((id) => id.endsWith('tacv2')),
            },
        picks: Object.fromEntries(
          chosen.filter((id) => id in positions).map((id) => [id, [positionField(positions[id]!)]]),
        ),
        lastMessages: Object.fromEntries(chosen.filter((id) => id in lasts).map((id) => [id, lasts[id]!])),
      };
    };
    const { worker: _worker, ...request } = observed;
    const properties: ObservedPageRequest = {
      ...request,
      context: 'page',
      id: 'p:1',
      url: `${ORIGIN}/api/chatsvc/emea/v1/users/ME/properties`,
      headerNames: ['authorization', 'x-ms-client-version'],
    };
    let storeCalls = 0;
    const store = f.deps.store.bind(f.deps);
    f.deps.store = async (ids) => {
      storeCalls++;
      order.push('store');
      // A cleared client has no conversation store at first, then one without the fields and the self-chat.
      if (storeCalls <= (o.notReady ?? 0)) {
        if (storeCalls === 1) throw new Error('teams-cache-unavailable');
        return { ...(await store(ids)), fieldPaths: [], selfChat: false };
      }
      return store(ids);
    };
    f.deps.clearStores = async () => {
      order.push('clear');
      return [...COLD_STORAGE_TYPES];
    };
    f.deps.observePage = async () => {
      order.push('observe-page');
      return properties;
    };
    f.deps.observe = vi.fn(async (): Promise<ObservedClientRequest> => {
      throw new Error('the worker route is not used');
    });
    f.deps.wait = async () => undefined;
    f.deps.observedStatus = async () => 200;
    f.deps.workerMessageHeaders = async () => null;
    return { ...f, order, properties, positions, lasts, controls };
  }

  it('reads through the page after a cold load: clear, observe the page request, wait for the store, 4 reads', async () => {
    const run = coldPage({ notReady: 2 });
    const report = await diagnoseTeamsHistory(run.deps, TENANT, { only: 'cold-page-read' });
    expect(report.stoppedAt).toBeNull();
    expect(run.order.slice(0, 5)).toEqual(['clear', 'observe-page', 'store', 'store', 'store']);
    expect(run.deps.observe).not.toHaveBeenCalled();
    expect(run.calls.map(conversationOf)).toEqual(['48:notes', CHAT, CHAT, CHANNEL]);
    expect(run.calls.every((c) => c.context === 'page' && c.worker === null)).toBe(true);
    expect(run.calls[0]!.change).toEqual({
      path: '/api/chatsvc/emea/v1/users/ME/conversations/48%3Anotes/messages',
      query: { ...HISTORY_QUERY },
    });
    expect(report.cold).toEqual({ cleared: ['indexeddb', 'cache_storage', 'service_workers'] });
    expect(report.observed).toMatchObject({
      method: 'GET',
      kind: 'properties',
      context: 'page',
      conversationForm: '<none>',
      queryNames: [],
      headerNames: ['authorization', 'x-ms-client-version'],
      status: 200,
    });
    expect(report.observed?.worker).toBeUndefined();
    expect(report.storeWait).toEqual({ attempts: 3, ready: true });
    expect(report.historyQuery).toEqual({ source: 'client', values: HISTORY_QUERY, assumed: ['pageSize'] });
    // Each read: the status, the envelope result and the message count of the answer, all in the page.
    expect(report.requests.map((r) => [r.status, r.envelope, r.count, r.context])).toEqual([
      [200, true, 1, 'page'],
      [200, true, 2, 'page'],
      [200, true, 2, 'page'],
      [200, true, 2, 'page'],
    ]);
    expect(report.chat?.firstAnswer?.metadataFields?.map((f) => f.name)).toEqual(['backwardLink', 'syncState']);
    expect(report.unread).toMatchObject({ unchanged: true });
    expect(report.channel).toMatchObject({ found: true, replies: 1, unreadUnchanged: true });
    expect(report.markerWrites).toEqual({ self: 0, other: 0, sources: {} });
    const text = JSON.stringify(report);
    for (const secret of SECRETS) expect(text).not.toContain(secret);
    expect(redactionViolations(report)).toEqual([]);
  });

  it('stops with store-not-ready when the conversation store does not fill in time, and sends nothing', async () => {
    const run = coldPage({ notReady: 999 });
    const report = await diagnoseTeamsHistory(run.deps, TENANT, { only: 'cold-page-read' });
    expect(report.stoppedAt).toBe('store-not-ready');
    expect(report.storeWait).toEqual({ attempts: STORE_WAIT_ATTEMPTS, ready: false });
    expect(run.calls).toHaveLength(0);
    expect(report.requests).toEqual([]);
  });

  it('stops before any read when the observed request is not from the page, or the stores were not cleared', async () => {
    const worker = coldPage();
    worker.deps.observePage = async () => observed as unknown as ObservedPageRequest;
    expect((await diagnoseTeamsHistory(worker.deps, TENANT, { only: 'cold-page-read' })).stoppedAt).toBe(
      'observed-context',
    );
    expect(worker.calls).toHaveLength(0);
    const failed = coldPage();
    failed.deps.clearStores = async () => {
      throw new Error('cleared nothing');
    };
    const observePage = vi.spyOn(failed.deps, 'observePage');
    expect((await diagnoseTeamsHistory(failed.deps, TENANT, { only: 'cold-page-read' })).stoppedAt).toBe('cold-clear');
    expect(observePage).not.toHaveBeenCalled();
  });

  it('stops with older-link and records the metadata field names when the answer has no older-page link', async () => {
    const run = coldPage();
    const call = run.deps.call.bind(run.deps);
    run.deps.call = async (request, change) => {
      const response = await call(request, change);
      return conversationOf({ path: change.path! }) === CHAT
        ? { ...response, json: { ...(response.json as object), _metadata: { lastCompleteSegmentEndTime: 1 } } }
        : response;
    };
    const report = await diagnoseTeamsHistory(run.deps, TENANT, { only: 'cold-page-read' });
    expect(report.stoppedAt).toBe('older-link');
    expect(report.chat?.olderLink).toEqual({
      linkFields: [],
      check: 'older-page-link',
      metadataFields: [{ name: 'lastCompleteSegmentEndTime', type: 'number' }],
      segmentStartAfterOldest: null,
    });
    expect(report.chat?.firstAnswer?.metadataFields).toEqual([{ name: 'lastCompleteSegmentEndTime', type: 'number' }]);
    expect(run.calls.map(conversationOf)).toEqual(['48:notes', CHAT]);
  });

  it('stops with page-auth-differs and records the status and header names only, when the repeat is refused', async () => {
    const run = coldPage();
    run.deps.call = async () => ({ status: 401, json: { message: 'Bearer eyJhbGciOiJIUzI1NiJ9.x.y' }, text: null });
    run.deps.workerMessageHeaders = async () => ['x-ms-client-version', 'authorization', 'behavioroverride'];
    const report = await diagnoseTeamsHistory(run.deps, TENANT, { only: 'cold-page-read' });
    expect(report.stoppedAt).toBe('page-auth-differs');
    expect(report.pageAuth).toEqual({
      observed: { status: 200, headerNames: ['authorization', 'x-ms-client-version'] },
      repeat: { status: 401 },
      worker: { headerNames: ['authorization', 'behavioroverride', 'x-ms-client-version'] },
    });
    expect(JSON.stringify(report)).not.toContain('eyJhbGci');
    expect(redactionViolations(report)).toEqual([]);

    // 403 and no worker messages request in the window.
    const forbidden = coldPage();
    forbidden.deps.call = async () => ({ status: 403, json: {}, text: null });
    const second = await diagnoseTeamsHistory(forbidden.deps, TENANT, { only: 'cold-page-read' });
    expect(second.stoppedAt).toBe('page-auth-differs');
    expect(second.pageAuth?.worker).toBeNull();

    // The observed request itself was not answered 200: an ordinary status stop.
    const unknown = coldPage();
    unknown.deps.call = async () => ({ status: 401, json: {}, text: null });
    unknown.deps.observedStatus = async () => null;
    const third = await diagnoseTeamsHistory(unknown.deps, TENANT, { only: 'cold-page-read' });
    expect(third.stoppedAt).toBe('self-status');
    expect(third.pageAuth).toBeUndefined();
  });

  /** Changes the answer of the chat's first page (`startTime=1`); the older page and the other reads stay. */
  function editChatFirst(
    run: ReturnType<typeof coldPage>,
    edit: (json: Record<string, unknown>) => Record<string, unknown>,
  ): void {
    const call = run.deps.call.bind(run.deps);
    run.deps.call = async (request, change) => {
      const response = await call(request, change);
      return conversationOf({ path: change.path! }) === CHAT && change.query?.startTime === '1'
        ? { ...response, json: edit(response.json as Record<string, unknown>) }
        : response;
    };
  }
  const chatField = (unchangedAtOnce: boolean, unchangedAfterSettle: boolean) => ({
    path: 'properties.consumptionhorizon',
    type: 'string',
    unchangedAtOnce,
    unchangedAfterSettle,
    testChanged: !unchangedAtOnce || !unchangedAfterSettle,
    controlsChanged: 0,
  });
  const chatCheck = (
    fields: Array<ReturnType<typeof chatField> & { parts?: unknown }> = [chatField(true, true)],
    newMessage: boolean | null = false,
  ) => ({
    read: 'chat-first',
    conversation: 'chat',
    elapsedMs: 0,
    settleMs: UNREAD_SETTLE_MS,
    controls: 0,
    newMessage,
    fields,
  });

  it('compares the unread position after the chat read, also when the run then stops at older-link', async () => {
    const run = coldPage();
    const waits: number[] = [];
    run.deps.wait = async (ms) => {
      waits.push(ms);
    };
    editChatFirst(run, (json) => ({ ...json, _metadata: { lastCompleteSegmentEndTime: 1 } }));
    const report = await diagnoseTeamsHistory(run.deps, TENANT, { only: 'cold-page-read' });
    expect(report.stoppedAt).toBe('older-link');
    expect(run.calls.map(conversationOf)).toEqual(['48:notes', CHAT]);
    expect(report.unreadChecks).toEqual([chatCheck()]);
    // The baseline: 2 identical snapshots, 1 wait apart. Then the settle wait of the comparison.
    expect(waits).toEqual([BASELINE_WAIT_MS, UNREAD_SETTLE_MS]);
    expect(report.unread).toMatchObject({ unchanged: true });

    // A stop between the read and its comparison (here the envelope check): the final step still compares.
    const foreign = coldPage();
    editChatFirst(foreign, (json) => ({ ...json, tenantId: OBJECT }));
    const stopped = await diagnoseTeamsHistory(foreign.deps, TENANT, { only: 'cold-page-read' });
    expect(stopped.stoppedAt).toBe('chat-first-envelope');
    expect(stopped.unreadChecks).toEqual([chatCheck()]);
    expect(redactionViolations(stopped)).toEqual([]);
  });

  it('catches a delayed change of the unread position with the comparison after the settle wait', async () => {
    const run = coldPage();
    let settled = false;
    run.deps.wait = async (ms) => {
      if (ms === UNREAD_SETTLE_MS) settled = true;
    };
    const store = run.deps.store.bind(run.deps);
    run.deps.store = async (ids) => {
      const facts = await store(ids);
      return settled
        ? {
            ...facts,
            picks: {
              ...facts.picks,
              [CHAT]: [{ path: 'properties.consumptionhorizon', type: 'string', digest: 'bb' }],
            },
          }
        : facts;
    };
    const report = await diagnoseTeamsHistory(run.deps, TENANT, { only: 'cold-page-read' });
    expect(report.stoppedAt).toBe('unread-position-changed');
    expect(report.unreadChecks).toEqual([chatCheck([chatField(true, false)])]);
    expect(report.unread).toMatchObject({ unchanged: false });
    expect(run.calls.map(conversationOf)).toEqual(['48:notes', CHAT]);
  });

  it('follows a backwardLink-style older-page link once and records its forms, never its raw values', async () => {
    const run = coldPage();
    const link =
      `${chatPath}?startTime=1700000000000&pageSize=${PAGING_PAGE_SIZE}` +
      '&syncState=syncStateValue0123456789abcdef&cursor=Zq9Xw8Vu7Ts6Rr5Qp4';
    editChatFirst(run, (json) => ({ ...json, _metadata: { backwardLink: link, lastCompleteSegmentStartTime: 1 } }));
    const report = await diagnoseTeamsHistory(run.deps, TENANT, { only: 'cold-page-read' });
    expect(report.stoppedAt).toBeNull();
    expect(run.calls.map(conversationOf)).toEqual(['48:notes', CHAT, CHAT, CHANNEL]);
    // The self-chat keeps the client query; the chat's first page and the channel use the small page size.
    expect(run.calls.map((c) => c.change.query?.pageSize)).toEqual(['200', '5', '5', '5']);
    expect(run.calls[1]!.change.query).toMatchObject({ view: HISTORY_QUERY.view, startTime: '1', pageSize: '5' });
    expect(report.chat?.pageSize).toBe(PAGING_PAGE_SIZE);
    expect(report.chat?.olderLink).toEqual({
      field: 'backwardLink',
      metadata: '_metadata',
      queryNames: ['cursor', 'pageSize', 'startTime', 'syncState'],
      path: expect.any(String),
      valueForms: {
        cursor: { form: 'text', length: 18, classes: 'letters,digits' },
        pageSize: { form: 'integer', digits: 1 },
        startTime: { form: 'integer', digits: 13 },
        syncState: { form: 'text', length: 30, classes: 'letters,digits' },
      },
    });
    expect(report.unreadChecks?.map((c) => [c.read, c.conversation])).toEqual([
      ['chat-first', 'chat'],
      ['chat-older', 'chat'],
      ['channel', 'channel'],
    ]);
    expect(report.channel).toMatchObject({ found: true, pageSize: PAGING_PAGE_SIZE, unreadUnchanged: true });
    const text = JSON.stringify(report);
    for (const raw of ['syncStateValue0123456789abcdef', 'Zq9Xw8Vu7Ts6Rr5Qp4', '1700000000000'])
      expect(text).not.toContain(raw);
    expect(redactionViolations(report)).toEqual([]);
  });

  it('stops with older-link without a link and records the metadata fields and 2 booleans', async () => {
    const run = coldPage();
    editChatFirst(run, (json) => ({
      ...json,
      _metadata: {
        lastCompleteSegmentStartTime: now - 10 * day,
        lastCompleteSegmentEndTime: now,
        syncState: 'syncStateValue0123456789abcdef',
      },
    }));
    const report = await diagnoseTeamsHistory(run.deps, TENANT, { only: 'cold-page-read' });
    expect(report.stoppedAt).toBe('older-link');
    expect(report.chat?.olderLink).toEqual({
      linkFields: [],
      check: 'older-page-link',
      metadataFields: [
        { name: 'lastCompleteSegmentEndTime', type: 'number' },
        { name: 'lastCompleteSegmentStartTime', type: 'number' },
        { name: 'syncState', type: 'string' },
      ],
      segmentStartAfterOldest: false,
    });
    expect(report.chat?.first?.paging?.newestFirst).toBe(false);
    expect(JSON.stringify(report)).not.toContain('syncStateValue0123456789abcdef');

    const later = coldPage();
    editChatFirst(later, (json) => ({ ...json, _metadata: { lastCompleteSegmentStartTime: now - day / 2 } }));
    const second = await diagnoseTeamsHistory(later.deps, TENANT, { only: 'cold-page-read' });
    expect(second.chat?.olderLink).toMatchObject({ segmentStartAfterOldest: true });
  });

  it('records for each answer whether the messages are newest first and the forms of id and sequenceId', async () => {
    const run = coldPage();
    editChatFirst(run, (json) => ({
      ...json,
      messages: [message(CHAT, now - day, { sequenceId: 12 }), message(CHAT, now - 2 * day, { sequenceId: 11 })],
    }));
    const report = await diagnoseTeamsHistory(run.deps, TENANT, { only: 'cold-page-read' });
    expect(report.stoppedAt).toBeNull();
    expect(report.chat?.first?.paging).toEqual({
      newestFirst: true,
      ids: [
        { field: 'id', types: ['string'], digits: [13] },
        { field: 'sequenceId', types: ['number'], digits: [2] },
      ],
    });
    expect(report.chat?.older?.paging).toEqual({
      newestFirst: false,
      ids: [
        { field: 'id', types: ['string'], digits: [13] },
        { field: 'sequenceId', types: ['undefined'], digits: [] },
      ],
    });
    expect(report.channel).toMatchObject({ paging: { newestFirst: false } });
    expect(redactionViolations(report)).toEqual([]);
  });

  // The controlled measurement: a settled baseline of the test conversations and of controls that the run never reads.
  const horizon = 'properties.consumptionhorizon';
  /** Calls `event` once at the `nth` wait of `ms` (1-based). */
  function onWait(run: ReturnType<typeof coldPage>, ms: number, event: (nth: number) => void): number[] {
    const waits: number[] = [];
    run.deps.wait = async (wanted) => {
      waits.push(wanted);
      if (wanted === ms) event(waits.filter((w) => w === ms).length);
    };
    return waits;
  }
  /** Calls `event` after the first read of the chat (`chat-first`) was answered. */
  function afterChatFirst(run: ReturnType<typeof coldPage>, event: () => void): void {
    const call = run.deps.call.bind(run.deps);
    run.deps.call = async (request, change) => {
      const response = await call(request, change);
      if (conversationOf({ path: change.path! }) === CHAT && change.query?.startTime === '1') event();
      return response;
    };
  }

  it('waits until a baseline of the test and control conversations settles, records its counts, then reads', async () => {
    const run = coldPage({ controls: CONTROLS });
    // A control moves between the first and the second snapshot, then the store is still.
    const waits = onWait(run, BASELINE_WAIT_MS, (nth) => {
      if (nth === 1) run.positions[CONTROLS[0]!] = 'd1;d9;d3';
    });
    const report = await diagnoseTeamsHistory(run.deps, TENANT, { only: 'cold-page-read' });
    expect(report.stoppedAt).toBeNull();
    expect(report.baseline).toEqual({
      rounds: 3,
      settled: true,
      conversations: 5,
      controls: 3,
      changed: [{ path: horizon, conversations: 1 }],
    });
    expect(waits.filter((w) => w === BASELINE_WAIT_MS)).toHaveLength(2);
    expect(report.store).toMatchObject({
      chatBasis: 'quiet-sequence',
      chatAgeDays: 3,
      channelBasis: 'recent',
      channelAgeDays: 0,
      controlChats: 2,
      controlChannels: 1,
    });
    expect(run.calls.map(conversationOf)).toEqual(['48:notes', CHAT, CHAT, CHANNEL]);
    // The controls are compared after each read and never read.
    expect(
      report.unreadChecks?.map((c) => [c.read, c.controls, c.fields.map((f) => [f.testChanged, f.controlsChanged])]),
    ).toEqual([
      ['chat-first', 3, [[false, 0]]],
      ['chat-older', 3, [[false, 0]]],
      ['channel', 3, [[false, 0]]],
    ]);
    const text = JSON.stringify(report);
    for (const id of CONTROLS) expect(text).not.toContain(id);
    expect(redactionViolations(report)).toEqual([]);
  });

  it.each(['cold-page-read', 'cold-store-drift'] as const)(
    'stops %s with store-not-settled when the baseline never settles, and reads only the self-chat',
    async (only) => {
      const run = coldPage({ controls: CONTROLS });
      const waits = onWait(run, BASELINE_WAIT_MS, (nth) => {
        // A new value at each wait: the first snapshot holds `d1;d2;d3`.
        run.positions[CONTROLS[1]!] = `d${nth + 1};d2;d3`;
      });
      const report = await diagnoseTeamsHistory(run.deps, TENANT, { only });
      expect(report.stoppedAt).toBe('store-not-settled');
      expect(report.baseline).toMatchObject({ rounds: BASELINE_ROUNDS, settled: false, conversations: 5 });
      expect(report.baseline?.changed).toEqual([{ path: horizon, conversations: 1 }]);
      expect(waits.filter((w) => w === BASELINE_WAIT_MS)).toHaveLength(BASELINE_ROUNDS - 1);
      expect(run.calls.map(conversationOf)).toEqual(only === 'cold-page-read' ? ['48:notes'] : []);
      expect(report.unreadChecks).toBeUndefined();
    },
  );

  it('stops with unread-position-changed when only the test chat changed, and records the parts as forms', async () => {
    const run = coldPage({ controls: CONTROLS });
    afterChatFirst(run, () => {
      run.positions[CHAT] = 'a1;b2;c1';
    });
    const report = await diagnoseTeamsHistory(run.deps, TENANT, { only: 'cold-page-read' });
    expect(report.stoppedAt).toBe('unread-position-changed');
    const integer = { form: 'integer', digits: 13 };
    expect(report.unreadChecks).toEqual([
      {
        ...chatCheck([
          {
            ...chatField(false, false),
            parts: {
              before: 3,
              after: 3,
              parts: [
                { changed: false, before: integer, after: integer },
                { changed: true, before: integer, after: integer },
                { changed: false, before: integer, after: integer },
              ],
            },
          },
        ]),
        controls: 3,
      },
    ]);
    expect(run.calls.map(conversationOf)).toEqual(['48:notes', CHAT]);
    expect(redactionViolations(report)).toEqual([]);
  });

  it('stops with unread-position-noisy when a control changed on the same path, and records a new message', async () => {
    const run = coldPage({ controls: CONTROLS });
    afterChatFirst(run, () => {
      run.positions[CHAT] = 'a2;b1;c1';
      run.positions[CONTROLS[2]!] = 'd1;d2;d4';
      run.lasts[CHAT] = 'm9';
    });
    const report = await diagnoseTeamsHistory(run.deps, TENANT, { only: 'cold-page-read' });
    expect(report.stoppedAt).toBe('unread-position-noisy');
    const [check] = report.unreadChecks!;
    expect(check).toMatchObject({ controls: 3, newMessage: true });
    expect(check!.fields).toMatchObject([{ path: horizon, testChanged: true, controlsChanged: 1 }]);
    expect(report.unread).toMatchObject({ unchanged: false });
    expect(run.calls.map(conversationOf)).toEqual(['48:notes', CHAT]);
  });

  it('measures the store drift without a read: cold load, baseline, the wait of a read run, counts only', async () => {
    const run = coldPage({ controls: CONTROLS });
    // In the wait: a control and the channel move, and a new message comes to the test chat.
    const waits = onWait(run, DRIFT_WAIT_MS, () => {
      run.positions[CONTROLS[0]!] = 'd1;d2;d5';
      run.positions[CHANNEL] = 'c1;c2;c4';
      run.lasts[CHAT] = 'm9';
    });
    const report = await diagnoseTeamsHistory(run.deps, TENANT, { only: 'cold-store-drift' });
    expect(report.stoppedAt).toBeNull();
    expect(run.calls).toEqual([]);
    expect(report.requests).toEqual([]);
    expect(run.order.slice(0, 2)).toEqual(['clear', 'observe-page']);
    expect(DRIFT_WAIT_MS).toBe(3 * UNREAD_SETTLE_MS);
    expect(waits).toEqual([BASELINE_WAIT_MS, DRIFT_WAIT_MS]);
    expect(report.baseline).toMatchObject({ settled: true, conversations: 5, controls: 3 });
    expect(report.drift).toEqual({
      waitMs: DRIFT_WAIT_MS,
      conversations: 5,
      fields: [{ path: horizon, type: 'string', changed: 2 }],
      newMessages: 1,
    });
    expect(report.markerWrites).toEqual({ self: 0, other: 0, sources: {} });
    expect(redactionViolations(report)).toEqual([]);
  });
});

describe('Teams history diagnosis gate', () => {
  const base = {
    BRIEF_TEAMS_TEST_PROFILE: '/tmp/teams-test-profile',
    BRIEF_TEAMS_SELF_CHECK: '1',
    [DIAGNOSE_FLAG]: join(tmpdir(), 'teams-history-report.json'),
  };

  it('opens only with the profile, the self-check opt-in and the diagnosis flag', () => {
    expect(teamsHistoryDiagnoseGate({})).toBeNull();
    expect(teamsHistoryDiagnoseGate({ ...base, BRIEF_TEAMS_TEST_PROFILE: '' })).toBeNull();
    expect(teamsHistoryDiagnoseGate({ ...base, BRIEF_TEAMS_SELF_CHECK: 'true' })).toBeNull();
    expect(teamsHistoryDiagnoseGate({ ...base, [DIAGNOSE_FLAG]: '' })).toBeNull();
    expect(teamsHistoryDiagnoseGate(base)).toEqual({
      profile: '/tmp/teams-test-profile',
      report: resolve(base[DIAGNOSE_FLAG]),
    });
  });

  it('refuses a report path that is relative, not JSON, inside the repository or refused by the caller', () => {
    expect(() => teamsHistoryDiagnoseGate({ ...base, [DIAGNOSE_FLAG]: 'report.json' })).toThrow('report-path');
    expect(() => teamsHistoryDiagnoseGate({ ...base, [DIAGNOSE_FLAG]: join(tmpdir(), 'r.txt') })).toThrow(
      'report-path',
    );
    expect(() =>
      teamsHistoryDiagnoseGate({ ...base, [DIAGNOSE_FLAG]: resolve('docs/validation/report.json') }),
    ).toThrow('report-in-repository');
    const refuse = () => {
      throw new Error('refused-by-caller');
    };
    expect(() => teamsHistoryDiagnoseGate(base, refuse)).toThrow('refused-by-caller');
  });

  it('runs only the request census when the step flag names it, and refuses any other step', () => {
    expect(teamsHistoryDiagnoseGate({ ...base, [DIAGNOSE_STEP_FLAG]: 'request-census' })).toEqual({
      profile: '/tmp/teams-test-profile',
      report: resolve(base[DIAGNOSE_FLAG]),
      step: 'request-census',
    });
    expect(teamsHistoryDiagnoseGate({ ...base, [DIAGNOSE_STEP_FLAG]: '' })).toEqual({
      profile: '/tmp/teams-test-profile',
      report: resolve(base[DIAGNOSE_FLAG]),
    });
    expect(() => teamsHistoryDiagnoseGate({ ...base, [DIAGNOSE_STEP_FLAG]: 'self' })).toThrow('teams-diagnose-step');
  });

  it('opens the cold census only for a test profile that the caller does not refuse', () => {
    expect(teamsHistoryDiagnoseGate({ ...base, [DIAGNOSE_STEP_FLAG]: 'cold-census' })).toEqual({
      profile: '/tmp/teams-test-profile',
      report: resolve(base[DIAGNOSE_FLAG]),
      step: 'cold-census',
    });
    const refused: string[] = [];
    const refuseProfile = (path: string) => {
      refused.push(path);
      if (path === resolve('/tmp/teams-test-profile')) throw new Error('profile-refused-by-caller');
    };
    expect(() => teamsHistoryDiagnoseGate({ ...base, [DIAGNOSE_STEP_FLAG]: 'cold-census' }, refuseProfile)).toThrow(
      'profile-refused-by-caller',
    );
    expect(refused).toContain(resolve('/tmp/teams-test-profile'));
    // The real Brief data folders are refused as a cold-census profile.
    const real = realBriefDataFolders()[0]!;
    expect(() =>
      teamsHistoryDiagnoseGate(
        { ...base, BRIEF_TEAMS_TEST_PROFILE: join(real, 'browser-profile'), [DIAGNOSE_STEP_FLAG]: 'cold-census' },
        (path) => refuseRealProfile(path, realBriefDataFolders()),
      ),
    ).toThrow('real Brief data folder');
  });

  it.each(['cold-page-read', 'cold-store-drift', 'cold-census-no-chat'] as const)(
    'opens %s only for a test profile that the caller does not refuse',
    (step) => {
      expect(teamsHistoryDiagnoseGate({ ...base, [DIAGNOSE_STEP_FLAG]: step })).toEqual({
        profile: '/tmp/teams-test-profile',
        report: resolve(base[DIAGNOSE_FLAG]),
        step,
      });
      const refused: string[] = [];
      expect(() =>
        teamsHistoryDiagnoseGate({ ...base, [DIAGNOSE_STEP_FLAG]: step }, (path) => {
          refused.push(path);
          if (path === resolve('/tmp/teams-test-profile')) throw new Error('profile-refused-by-caller');
        }),
      ).toThrow('profile-refused-by-caller');
      expect(refused).toContain(resolve('/tmp/teams-test-profile'));
      const real = realBriefDataFolders()[0]!;
      expect(() =>
        teamsHistoryDiagnoseGate(
          { ...base, BRIEF_TEAMS_TEST_PROFILE: join(real, 'browser-profile'), [DIAGNOSE_STEP_FLAG]: step },
          (path) => refuseRealProfile(path, realBriefDataFolders()),
        ),
      ).toThrow('real Brief data folder');
    },
  );

  it.each(['cold-census', 'cold-page-read', 'cold-store-drift', 'cold-census-no-chat'] as const)(
    'refuses the %s step before Chrome starts for a profile that is not the gate test profile',
    async (step) => {
      const dir = mkdtempSync(join(tmpdir(), 'brief-teams-cold-'));
      const other = mkdtempSync(join(tmpdir(), 'brief-teams-cold-other-'));
      try {
        const launch = vi.fn(async () => {
          throw new Error('launched');
        });
        const run = (gateProfile: string, realDataFolders: string[]) =>
          runCheck(['--profile', dir, '--source', 'teams-history', '--diagnose'], {
            sources: {
              'teams-history': teamsHistoryDiagnoseCheck({
                profile: gateProfile,
                report: join(other, 'report.json'),
                step,
              }),
            },
            realDataFolders,
            launch,
            stdout: () => undefined,
            stderr: () => undefined,
          });
        // Another profile than the gate's, and a profile inside a real Brief data folder.
        expect(await run(other, [])).toBe(2);
        expect(await run(dir, [dir])).toBe(2);
        expect(launch).not.toHaveBeenCalled();
      } finally {
        rmSync(dir, { recursive: true, force: true });
        rmSync(other, { recursive: true, force: true });
      }
    },
  );

  it('starts no browser without the gate or without --diagnose', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-teams-diagnose-'));
    try {
      const launch = vi.fn(async () => {
        throw new Error('launched');
      });
      const gate = { profile: dir, report: join(dir, 'report.json') };
      const run = (check: ReturnType<typeof teamsHistoryDiagnoseCheck>, argv: string[]) =>
        runCheck(['--profile', dir, '--source', 'teams-history', ...argv], {
          sources: { 'teams-history': check },
          realDataFolders: [],
          launch,
          stdout: () => undefined,
          stderr: () => undefined,
        });
      expect(await run(teamsHistoryDiagnoseCheck(null), ['--diagnose'])).toBe(2);
      expect(await run(teamsHistoryDiagnoseCheck(gate), [])).toBe(2);
      expect(launch).not.toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// The real run: only with BRIEF_TEAMS_TEST_PROFILE, BRIEF_TEAMS_SELF_CHECK=1 and BRIEF_TEAMS_HISTORY_DIAGNOSE.
const diagnosis = (() => {
  try {
    return teamsHistoryDiagnoseGate(process.env, (path) => refuseRealProfile(path, realBriefDataFolders()));
  } catch (error) {
    return error as Error;
  }
})();
it.skipIf(diagnosis === null)(
  'records the Teams history request and answer shapes (--diagnose)',
  async () => {
    if (diagnosis === null || diagnosis instanceof Error) throw diagnosis ?? new Error('no-gate');
    const code = await runCheck(['--profile', diagnosis.profile, '--source', 'teams-history', '--diagnose'], {
      sources: { 'teams-history': teamsHistoryDiagnoseCheck(diagnosis) },
    });
    expect(code).toBe(0);
    const report: unknown = JSON.parse(readFileSync(diagnosis.report, 'utf8'));
    expect(redactionViolations(report)).toEqual([]);
  },
  600000,
);
