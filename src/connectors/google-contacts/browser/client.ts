/**
 * Google Contacts acquisition through the account's signed-in Contacts page (add-browser-session-sources D5, D5a, D7,
 * D8, D14). It satisfies `GoogleContactsSourceClient`, so the connector, the mapper and the repository do not change.
 *
 * The real web app (seen 2026-12-06) reads the saved contacts through its own `batchexecute` call (rpc `YQqBqc`):
 * a form body whose `f.req` field holds the call's arguments, with the page's own `at` token. The People API does not
 * take the page's session. So the client loads the app for the account, observes the app's own list call, and calls
 * it again in the page with only the page token changed (`person.ts` gives the People API form). The labels are in
 * the app page's initial data.
 *
 * - Saved contacts only: the client calls only the list rpc (`GOOGLE_CONTACTS_READ_CALLS`).
 * - Removals: the app gives no sync token and no tombstone. The client reads the full list each run and reports the
 *   removal coverage as unverified (`browser-full:`): absence never deletes a card.
 * - A lost session throws `BrowserSignInNeededError`. A list of another form throws `BrowserNeedsUpdateError`, so
 *   nothing of that page commits and nothing is deleted. 1 person of another form is returned in the page's `bad`
 *   list, and 1 label of another form is skipped (make-source-imports-resilient 6.2).
 */
import { z } from 'zod';
import type { Page } from '../../../shared/node/browser-session/attach';
import { noteAuthenticatedRead } from '../../../shared/node/authenticatedRead.js';
import { BrowserNeedsUpdateError } from '../../../shared/node/browser-session/errors';
import type { Pacer } from '../../../shared/node/browser-session/pacing';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins';
import { parseItems } from '../../../shared/node/browser-session/shape';
import {
  createWebAppSession,
  GOOGLE_ACCOUNT_CHIP,
  type WebAppErrors,
} from '../../../shared/node/browser-session/webApp';
import type { GoogleContactsSourceClient, PeoplePage } from '../source-client';
import { GoogleContactsError } from '../errors';
import { parseContactGroupsPage, type GoogleContactGroupsPage } from '../groups-client';
import { groupFromApp, isGroupList, personFromApp, personKeyFromApp } from './person';

export interface GoogleContactsReadCall {
  name: string;
  method: 'GET' | 'POST';
  path: RegExp;
  /** The query keys the call may carry, each with the values it may have (null: any value). */
  query: Readonly<Record<string, readonly string[] | null>>;
}

/** The app's rpc of the saved-contacts list. */
export const GCONTACTS_LIST_RPC = 'YQqBqc';

/** The only calls the Google Contacts browser client makes. None of them changes a card or a label. */
export const GOOGLE_CONTACTS_READ_CALLS: readonly GoogleContactsReadCall[] = Object.freeze([
  // The web app page `/u/<n>/`, and the account entry `/?authuser=<address>` (`/u/?authuser=` answers 404).
  { name: 'gcontacts.app', method: 'GET', path: /^\/(u\/\d{1,2}\/)?$/, query: { authuser: null } },
  {
    name: 'gcontacts.people',
    method: 'POST',
    // The first account's page is `/` and calls `/_/…`; another account's page is `/u/<n>/`.
    path: /^(\/u\/\d{1,2})?\/_\/ContactsUi\/data\/batchexecute$/,
    // The client changes only the form body of the app's own request, so the request keeps the app's query: the rpc
    // and the app's request keys (seen 2026-12-06). None of these keys names an operation.
    query: {
      rpcids: [GCONTACTS_LIST_RPC],
      'source-path': null,
      'f.sid': null,
      bl: null,
      hl: null,
      'soc-app': null,
      'soc-platform': null,
      'soc-device': null,
      _reqid: null,
      rt: null,
    },
  },
]);

export function isGoogleContactsReadCall(method: string, pathWithQuery: string): boolean {
  let url: URL;
  try {
    url = new URL(pathWithQuery, 'http://contacts.invalid');
  } catch {
    return false;
  }
  return GOOGLE_CONTACTS_READ_CALLS.some(
    (call) =>
      call.method === method.toUpperCase() &&
      call.path.test(url.pathname) &&
      [...url.searchParams].every(([key, value]) => {
        const allowed = call.query[key];
        return allowed === null || (allowed !== undefined && allowed.includes(value));
      }) &&
      // The list call always names its rpc.
      (call.name !== 'gcontacts.people' || url.searchParams.get('rpcids') === GCONTACTS_LIST_RPC),
  );
}

export function assertGoogleContactsReadCall(method: string, pathWithQuery: string): void {
  if (!isGoogleContactsReadCall(method, pathWithQuery)) throw new Error('google-contacts-call-not-allowed');
}

export interface GoogleContactsBrowserClientOptions {
  origins: ProviderOriginSet;
  pacer: Pacer;
  signal: AbortSignal;
  /** The account's address. The client opens that account's contacts through Google's `authuser`. */
  account: string;
  now?: () => number;
  /** How long to wait for the web app's first data call. Default 30 s. */
  observeTimeoutMs?: number;
}

/** The sync token of a full read: the web app gave none, so the next run reads the full list again. */
const FULL_READ = /^browser-full:\d{1,16}$/;

/** The list answer of the app: `[persons, _, next page token?, …]`. */
const listShape = z
  .array(z.unknown())
  .min(1)
  .refine((answer) => answer[0] === null || Array.isArray(answer[0]))
  .refine((answer) => answer[2] === undefined || answer[2] === null || typeof answer[2] === 'string');

/** 1 person of the list answer in the People API form; an element that `personFromApp` refuses fails the check. */
const personItem = z.unknown().transform((raw, ctx): Record<string, unknown> => {
  try {
    return personFromApp(raw);
  } catch (error) {
    if (!(error instanceof BrowserNeedsUpdateError)) throw error;
    ctx.addIssue({ code: 'custom', message: 'person of another form' });
    return z.NEVER;
  }
});

/** 1 label of the label list in the People API form; a label of another form fails the check. */
const groupItem = z.unknown().transform((raw, ctx): Record<string, unknown> => {
  const group = groupFromApp(raw);
  if (group !== null) return group;
  ctx.addIssue({ code: 'custom', message: 'label of another form' });
  return z.NEVER;
});

const ERRORS: WebAppErrors = {
  throttled: (status) => new GoogleContactsError('google-contacts-rate-limited', status),
  unavailable: (status) => new GoogleContactsError('google-contacts-unavailable', status),
};

/** The payload of rpc `rpc` in a `batchexecute` answer, or undefined when the answer has none. */
export function batchPayload(answer: string, rpc: string): unknown {
  const body = answer.replace(/^\)\]\}'[^\n]*\n?/, '');
  for (const line of body.split('\n')) {
    if (!line.startsWith('[')) continue;
    let rows: unknown;
    try {
      rows = JSON.parse(line);
    } catch {
      continue;
    }
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!Array.isArray(row) || row[0] !== 'wrb.fr' || row[1] !== rpc) continue;
      if (typeof row[2] !== 'string') return undefined;
      try {
        return JSON.parse(row[2]) as unknown;
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/** Runs in the page: the data of each `AF_initDataCallback` script of the app page. */
const INIT_DATA_IN_PAGE = `(() => [...document.scripts].map((s) => s.textContent || '').filter((t) => t.startsWith('AF_initDataCallback')).map((t) => { const m = /data:([\\s\\S]*), sideChannel: \\{\\}\\}\\);?\\s*$/.exec(t); try { return m ? JSON.parse(m[1]) : null; } catch { return null; } }))()`;

export function createGoogleContactsBrowserClient(
  page: Page,
  o: GoogleContactsBrowserClientOptions,
): GoogleContactsSourceClient {
  const now = o.now ?? Date.now;
  const app = createWebAppSession(page, {
    origin: o.origins.app.contacts,
    signInOrigin: o.origins.signIn,
    entry: `/?authuser=${encodeURIComponent(o.account)}`,
    observe: { method: 'POST', urlIncludes: `rpcids=${GCONTACTS_LIST_RPC}` },
    account: { address: o.account, ...GOOGLE_ACCOUNT_CHIP },
    pacer: o.pacer,
    signal: o.signal,
    ...(o.observeTimeoutMs ? { observeTimeoutMs: o.observeTimeoutMs } : {}),
    assertCall: assertGoogleContactsReadCall,
    where: 'gcontacts.app',
  });

  return {
    async listConnections(request = {}): Promise<PeoplePage> {
      // A full read has no changes to ask for: restart the read as a full one, with removals unverified.
      if (request.syncToken !== undefined)
        throw new GoogleContactsError('google-contacts-sync-expired', FULL_READ.test(request.syncToken) ? null : 410);
      const opened = await app.open();
      // The app's own list call, on its own path, with only the page token changed: `f.req` is
      // `[[[rpc, "<arguments>", …]]]`.
      const response = await app.call(
        {
          path: new URL(opened.observed.url).pathname,
          query: { rpcids: GCONTACTS_LIST_RPC },
          formJsonSet: { field: 'f.req', set: [{ path: [0, 0, 1, 0], value: request.pageToken ?? null }] },
        },
        ERRORS,
      );
      if (response.status === 400 && request.pageToken !== undefined)
        throw new GoogleContactsError('google-contacts-bad-page-token', 400);
      if (response.status !== 200 || response.text === null) throw new BrowserNeedsUpdateError('gcontacts.people');
      // The frame of the answer first, then each person on its own: 1 person of another form is returned in `bad`
      // with its key, and the connector sets it aside (make-source-imports-resilient 6.2).
      const {
        frame: answer,
        items: connections,
        bad,
      } = parseItems(
        {
          frame: listShape,
          items: (frame) => (frame[0] as unknown[] | null) ?? [],
          item: personItem,
          key: personKeyFromApp,
        },
        batchPayload(response.text, GCONTACTS_LIST_RPC),
        'gcontacts.people',
      );
      const next = typeof answer[2] === 'string' && answer[2] ? answer[2] : null;
      if (next !== null && next === request.pageToken) throw new BrowserNeedsUpdateError('gcontacts.people');
      noteAuthenticatedRead();
      return {
        connections,
        nextPageToken: next,
        nextSyncToken: next === null ? `browser-full:${Math.floor(now())}` : null,
        ...(bad.length > 0 ? { bad: bad.map((entry) => entry.key) } : {}),
      };
    },
    async readContactGroupsPage(request = {}): Promise<GoogleContactGroupsPage> {
      request.signal?.throwIfAborted();
      // The labels are in the app page's initial data: 1 page.
      if (request.pageToken) throw new GoogleContactsError('google-contacts-bad-page-token', 400);
      await app.open();
      // A failed read of the page is an error of this run, never "no labels".
      const data = (await page.evaluate(INIT_DATA_IN_PAGE)) as unknown;
      const lists = (Array.isArray(data) ? data : [])
        .map((d) => (Array.isArray(d) ? (d as unknown[])[0] : undefined))
        .filter((d) => Array.isArray(d) && d.length > 0 && isGroupList(d));
      // Every real account shows its system labels. No list is a changed page: a complete snapshot of 0 labels would
      // remove every imported label of the account (second review pass 2026-12-07).
      if (lists.length !== 1) throw new BrowserNeedsUpdateError('gcontacts.groups');
      // Each label on its own (make-source-imports-resilient 6.2). A label of another form, such as a label with an
      // empty name, concerns that label only: no contact depends on its name, so it is skipped and nothing is set
      // aside. A list whose labels all have another form is a changed page.
      const { items: groups, bad } = parseItems(
        { frame: z.array(z.unknown()), items: (frame) => frame, item: groupItem, key: () => null },
        lists[0],
        'gcontacts.groups',
      );
      if (groups.length === 0 && bad.length > 0) throw new BrowserNeedsUpdateError('gcontacts.groups');
      try {
        return parseContactGroupsPage({ contactGroups: groups });
      } catch (error) {
        if (error instanceof GoogleContactsError) throw new BrowserNeedsUpdateError('gcontacts.groups');
        throw error;
      }
    },
  };
}
