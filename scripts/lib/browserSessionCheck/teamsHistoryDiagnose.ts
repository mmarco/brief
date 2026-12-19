/**
 * The Teams history diagnosis (import-full-teams-history tasks 1.1 to 1.4). It runs once, by hand, against the user's
 * own work account in an isolated profile, so that the history client can be written against the real request and
 * answer shapes.
 *
 * Gate: `BRIEF_TEAMS_TEST_PROFILE`, `BRIEF_TEAMS_SELF_CHECK=1` (the existing self-read opt-in) and
 * `BRIEF_TEAMS_HISTORY_DIAGNOSE=<absolute report path>` (this mode), plus `--diagnose` on the check. Without all of
 * them nothing starts. `BRIEF_TEAMS_HISTORY_DIAGNOSE_STEP=request-census` runs only the request census.
 * `BRIEF_TEAMS_HISTORY_DIAGNOSE_STEP=cold-census` clears the Teams origin's IndexedDB, Cache Storage and service worker
 * in the isolated check profile (`clearTeamsClientStores`; cookies and local storage stay), then runs the request
 * census, so that the client sends its own history requests again and the census records their value forms. It sends
 * nothing of its own. The gate refuses the step for a profile that the caller refuses (the real Brief data folders).
 *
 * `BRIEF_TEAMS_HISTORY_DIAGNOSE_STEP=cold-page-read` is the preferred route (decision "Read through the page after a
 * cold load"). It clears the same stores in `about:blank`, arms the PAGE observer with a retention for
 * `PAGE_CHAT_SERVICE_MATCH` before the Teams document loads, loads Teams and opens the self-chat, and observes the GET
 * that the page itself sends under the chat-service user root (after a cold load: `…/users/ME/properties`). It waits
 * until the conversation store is filled again (`store-not-ready` after `STORE_WAIT_ATTEMPTS` reads), then does the
 * same 4 reads as the normal run in the page (`callInPage`), with `HISTORY_QUERY`. The chat's first page and the
 * channel read use `pageSize=PAGING_PAGE_SIZE`, so that the answer shows the paging shape. It stops with `older-link`
 * when an answer has no older-page link, and with `page-auth-differs` when the page got 200 for its own request and the
 * repeat got 401 or 403. The worker route below stays as recorded evidence: on the real client Trusted Types refused the
 * marked worker address and the workers kept their own `fetch` (fourth run, 2026-12-15).
 *
 * After each read of a conversation other than the self-chat, every route reads that conversation's unread-position
 * fields again at once and after `UNREAD_SETTLE_MS`, and records per field path whether it changed. When the run stops
 * after a read and before its comparison, a final step makes the comparison.
 *
 * The cold steps make this a controlled measurement. After the self-chat read and before any other read, they take a
 * baseline: snapshots of the unread-position fields of the test chat, the test channel and the controls (up to 8 other
 * unread chats and up to 3 other channels that the run never reads), `BASELINE_WAIT_MS` apart, until 2 consecutive
 * snapshots are identical (`store-not-settled` after `BASELINE_ROUNDS`). The test chat is preferably quiet: its last
 * message is 1 day old or older. Each comparison also counts per field path the controls that changed. A change of the
 * test conversation on a path where no control changed stops with `unread-position-changed`; a change on a path where a
 * control changed too stops with `unread-position-noisy`. For a changed text field the report keeps the `;`-separated
 * part counts and each part's form, never a value. `BRIEF_TEAMS_HISTORY_DIAGNOSE_STEP=cold-store-drift` is the no-read
 * control run: the same cold load, choice and baseline, then `DRIFT_WAIT_MS` (the wait of a full read run) and 1
 * comparison. It sends no request of its own.
 *
 * The request census (`requestCensus.ts`) runs when the observation of a history request fails, or alone. It sends no
 * request: it reloads Teams, opens the self-chat as the observation does, and counts the requests that the browser
 * makes, by sending context (page, dedicated, shared or service worker) and masked path.
 *
 * Where it reads. The Teams client sends its chat-service requests from dedicated workers that the page starts (request
 * census, 2026-12-14). The run arms the worker observer (`observeWorker.ts`) before it loads Teams, observes 1 GET under
 * the chat-service root (`CHAT_SERVICE_MATCH`) in the worker that sent it and repeats it in that same worker
 * (`callInWorker`). A warm client sends no history request on load (third real run, 2026-12-14), so the observed
 * request is a history request when one appears, and else the client's direct-conversation lookup that the people
 * search of the self-chat step causes. Only when the page itself sent the request does it repeat it in the page
 * (`callInPage`). If the worker ended, it observes again, at most `WORKER_RETRIES` more times for each request, and
 * never sends a worker's request from the page.
 *
 * What it sends. Only GET requests on the Teams chat service messages path
 * (`/api/chatsvc/<region>/v1/users/ME/conversations/<id>/messages`), at most 4: the self-chat, the first and the older
 * page of 1 chat with unread messages, and the first page of 1 channel. Each one reuses 1 observed request of the Teams
 * client under the same chat-service root and region, with a changed path (the conversation's messages path) and a
 * changed query: the client's own history query without its page position, or `HISTORY_QUERY` (assumed) for a lookup.
 * `guardHistoryRead` refuses any other request before it reaches the page or the worker. It opens no conversation
 * except the self-chat, sends no write and no read-marker request. Header values, cookies and tokens stay in the context
 * that sent the request.
 *
 * The read-marker watch hears every request of the page, its subframes, its dedicated workers, the shared workers and
 * the service worker of the Teams origin (the census tap) and stops the run at a write to a conversation other than
 * the self-chat.
 *
 * What it records. Shapes only: field names, value types, array lengths, the form of an id or cursor with the opaque
 * part replaced, HTTP status, header NAMES and query parameter NAMES. Never a message body, a name, an address, a
 * tenant id, a full conversation id, a header value, a cookie or a token. `redactionViolations` checks the whole report
 * before it is written. It stops at the first unexpected shape and records the check that stopped it.
 */
import { writeFileSync } from 'node:fs';
import { isAbsolute, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BrowserSession } from '../../../src/main/browser-session';
import { readSignedInIdentity } from '../../../src/main/browser-session/identity';
import type { OutlookPrincipal } from '../../../src/connectors/teams/identity';
import { openTeamsMemberPage } from '../../../src/connectors/teams/memberPage';
import { verifyChatPosition } from '../../../src/connectors/teams/readPositions';
import { inboxReadBounds } from '../../../src/shared/web/inboxDateRange';
import { historyConversation, parseTeamsPage, TEAMS_SELF_CHAT } from '../../../src/connectors/teams/pages';
import {
  callInPage,
  ensureObserver,
  observedStatus,
  observeRequest,
  type InPageResponse,
  type ObservedRequest,
  type RequestChange,
  type RequestMatch,
} from '../../../src/shared/node/browser-session/observe';
import {
  armWorkerObserver,
  callInWorker,
  disarmWorkerObserver,
  observeWorkerRequest,
  workerArming,
  workerStats,
  WorkerGoneError,
  WORKER_RETRIES,
  type ObservedClientRequest,
  type ObservedPageRequest,
  type WorkerArming,
  type WorkerStats,
} from '../../../src/shared/node/browser-session/observeWorker';
import { PROVIDER_ORIGINS } from '../../../src/shared/node/browser-session/providerOrigins';
import {
  CHAT_SERVICE_PATH,
  changedUrl,
  clearTeamsClientStores,
  guardHistoryRead,
  HISTORY_QUERY,
  historyRequestChange,
  isChatServiceRequest,
  linkRequestChange,
} from '../../../src/connectors/teams/browser/client';
// Types only: `requestCensus.ts` imports this module, so the census itself is loaded on use.
import type { CensusPage, CensusTap, RequestCensus, TapSource } from './requestCensus';
import { isPlainName, maskPath } from './structure';
import { openSelfChat } from './teams';

/** The flag of this mode: the absolute path of the JSON report. */
export const DIAGNOSE_FLAG = 'BRIEF_TEAMS_HISTORY_DIAGNOSE';
/** Optional: `request-census` runs that step alone; `cold-census` clears the Teams client stores first. */
export const DIAGNOSE_STEP_FLAG = 'BRIEF_TEAMS_HISTORY_DIAGNOSE_STEP';
const TEAMS_ORIGIN = PROVIDER_ORIGINS.microsoft.app.teams ?? 'https://teams.cloud.microsoft';
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

// ---------------------------------------------------------------------------------------------------------------------
// Gate

export type DiagnoseStep =
  'request-census' | 'cold-census' | 'cold-census-no-chat' | 'cold-page-read' | 'cold-store-drift';
const STEPS: readonly DiagnoseStep[] = [
  'request-census',
  'cold-census',
  'cold-census-no-chat',
  'cold-page-read',
  'cold-store-drift',
];
/** The steps that clear the Teams client stores of the profile: the isolated test profile only. */
const COLD_STEPS: readonly DiagnoseStep[] = [
  'cold-census',
  'cold-census-no-chat',
  'cold-page-read',
  'cold-store-drift',
];

export interface DiagnoseGate {
  profile: string;
  report: string;
  /** Run only this step. */
  step?: DiagnoseStep;
}

const comparable = (path: string): string =>
  process.platform === 'darwin' || process.platform === 'win32' ? path.toLowerCase() : path;

/**
 * The gate of the mode. Null unless the test profile, the self-check opt-in and the diagnosis flag are all set. The
 * report path must be absolute, end in `.json` and be outside the repository; `refuse` can refuse it too (the real
 * Brief data folders). The `cold-census`, `cold-page-read` and `cold-store-drift` steps clear stores in the profile, so
 * `refuse` also checks the profile path for them.
 */
export function teamsHistoryDiagnoseGate(
  env: Readonly<Record<string, string | undefined>>,
  refuse: (path: string) => void = () => undefined,
): DiagnoseGate | null {
  const profile = env.BRIEF_TEAMS_TEST_PROFILE;
  const report = env[DIAGNOSE_FLAG];
  if (!profile || env.BRIEF_TEAMS_SELF_CHECK !== '1' || !report) return null;
  if (!isAbsolute(report) || !report.toLowerCase().endsWith('.json')) throw new Error('teams-diagnose-report-path');
  const raw = env[DIAGNOSE_STEP_FLAG];
  const step = STEPS.find((s) => s === raw);
  if (raw && !step) throw new Error('teams-diagnose-step');
  const path = resolve(report);
  const root = comparable(resolve(REPO_ROOT));
  const candidate = comparable(path);
  if (candidate === root || candidate.startsWith(root.endsWith(sep) ? root : root + sep))
    throw new Error('teams-diagnose-report-in-repository');
  refuse(path);
  if (step && COLD_STEPS.includes(step)) refuse(resolve(profile));
  return { profile, report: path, ...(step ? { step } : {}) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Redaction

const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const GUID_LIKE = /^[0-9a-f]{8}[-_][0-9a-f]{4}[-_][0-9a-f]{4}[-_][0-9a-f]{4}[-_][0-9a-f]{12}$/i;
const digitCount = (text: string): number => text.replace(/\D/g, '').length;

/** A field name that can be printed: a plain name that does not look like an id, an address or a token. */
export function isSafeName(name: string): boolean {
  return (
    isPlainName(name) &&
    name.length <= 40 &&
    !/[:@]/.test(name) &&
    !GUID.test(name) &&
    !GUID_LIKE.test(name) &&
    !/eyJ/.test(name) &&
    !/bearer/i.test(name) &&
    !(name.length >= 16 && digitCount(name) >= 3)
  );
}

export type Shape = string | number | boolean | null | Shape[] | { [key: string]: Shape };

/** The most elements of 1 array that a shape describes. */
const ARRAY_SAMPLE = 8;

/** The shape of a JSON value: field names, value types and array lengths. No value is kept. */
export function redactShape(value: unknown, depth = 5): Shape {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    if (depth <= 0) return `array(${value.length})`;
    const items = value.slice(0, ARRAY_SAMPLE).map((item) => redactShape(item, depth - 1));
    const distinct = [...new Set(items.map((item) => JSON.stringify(item)))];
    if (distinct.length <= 1) return { [`array(${value.length})`]: items[0] ?? 'none' };
    return [`array(${value.length})`, ...distinct.map((item) => JSON.parse(item) as Shape)];
  }
  if (typeof value === 'object') {
    if (depth <= 0) return 'object';
    const out: { [key: string]: Shape } = {};
    let masked = 0;
    let maskedShape: Shape | undefined;
    for (const key of Object.keys(value).sort()) {
      const child = (value as Record<string, unknown>)[key];
      if (!isSafeName(key)) {
        masked += 1;
        maskedShape ??= redactShape(child, depth - 1);
        continue;
      }
      out[key] = redactShape(child, depth - 1);
    }
    if (masked) out[`<key>*${masked}`] = maskedShape ?? 'unknown';
    return out;
  }
  return typeof value;
}

/** Words of an id form that are structure, not identity. */
const FORM_WORDS: ReadonlySet<string> = new Set([
  'thread',
  'v2',
  'tacv2',
  'skype',
  'unq',
  'gbl',
  'spaces',
  'orgid',
  'messageid',
  'notes',
]);
/** What may follow `@` in an id form. */
const FORM_SUFFIXES: ReadonlySet<string> = new Set(['thread.v2', 'thread.tacv2', 'thread.skype', 'unq.gbl.spaces']);
const FORM_SEPARATORS = /([:@;=.,/?&|])/;
const PLACEHOLDER = /^<(id|key|url|address|long|path)>$/;

function addressFree(form: string): boolean {
  const parts = form.split('@');
  for (let i = 1; i < parts.length; i++) {
    if (!parts[i - 1]!.endsWith('…')) return false;
    if (!FORM_SUFFIXES.has(parts[i]!.split(/[;?&/]/)[0]!.toLowerCase())) return false;
  }
  return true;
}

/**
 * The form of an id or a cursor: separators and structural words stay; numbers of 4 or more digits become `#<length>`;
 * every other part becomes `…`. A URL gives the form of its last path segment. `19:abc@thread.v2` → `19:…@thread.v2`.
 */
export function idForm(value: string): string {
  if (value.length > 4096) return '<long>';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    const last = value.split(/[?#]/)[0]!.split('/').at(-1) ?? '';
    let decoded = last;
    try {
      decoded = decodeURIComponent(last);
    } catch {
      return '<url>/<id>';
    }
    return `<url>/${idForm(decoded)}`;
  }
  const form = value
    .split(FORM_SEPARATORS)
    .map((part, index) => {
      if (index % 2 === 1 || part === '') return part;
      if (FORM_WORDS.has(part.toLowerCase())) return part;
      if (/^\d{1,3}$/.test(part)) return part;
      if (/^\d+$/.test(part)) return `#${part.length}`;
      return '…';
    })
    .join('');
  return addressFree(form) ? form : '<address>';
}

const TYPE_WORD =
  /^(string|number|boolean|null|object|undefined|unknown|none|bigint|symbol|function|mixed|array)$|^array\(\d+\)$|^<key>\*\d+$|^\+\d+$/;

function textReason(text: string): string | null {
  if (TYPE_WORD.test(text)) return null;
  if (text.length > 160) return 'long';
  if (/\s/.test(text)) return 'text';
  if (GUID.test(text) || GUID_LIKE.test(text)) return 'guid';
  if (/eyJ/.test(text) || /bearer/i.test(text)) return 'token';
  if (/\d{5,}/.test(text)) return 'number';
  if (!addressFree(text)) return 'address';
  // `<opaque:N>` is the census mark of an opaque path segment of N characters (`requestCensus.ts`).
  for (const part of text.replace(/<opaque:\d{1,4}>/g, '<opaque>').split(FORM_SEPARATORS)) {
    if (part === '' || FORM_SEPARATORS.test(part) || part === '…' || PLACEHOLDER.test(part)) continue;
    if (/^\d{1,3}$/.test(part) || /^#\d{1,4}$/.test(part) || FORM_WORDS.has(part.toLowerCase())) continue;
    if (/^<[a-z]+>\*?\d*$/.test(part)) continue;
    if (!isSafeName(part.replace(/^[-_$]+|[-_*()+]+$/g, '') || 'x')) return 'opaque';
    if (part.length >= 16 && digitCount(part) >= 3) return 'opaque';
  }
  return null;
}

/**
 * Every place in `value` that holds what the report must not: a text, an address, a bearer value, a GUID, a long
 * number or an opaque id, as a key or as a value. Each entry names the place and the reason, never the value.
 */
export function redactionViolations(value: unknown): string[] {
  const out: string[] = [];
  const walk = (node: unknown, path: string): void => {
    if (node === null || typeof node === 'number' || typeof node === 'boolean' || node === undefined) return;
    if (typeof node === 'string') {
      const reason = textReason(node);
      if (reason) out.push(`${path || '.'}: ${reason}`);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, `${path}[${index}]`));
      return;
    }
    if (typeof node === 'object') {
      for (const [key, child] of Object.entries(node)) {
        const reason = textReason(key);
        const name = reason ? '<key>' : key;
        if (reason) out.push(`${path}.<key>: key ${reason}`);
        walk(child, `${path}.${name}`);
      }
      return;
    }
    out.push(`${path}: ${typeof node}`);
  };
  walk(value, '');
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Value forms of the history query

/** The history query parameters whose value form a report keeps. Every other parameter stays a name only. */
export const FORM_PARAMS = ['pageSize', 'startTime', 'view', 'syncState'] as const;
export type FormParam = (typeof FORM_PARAMS)[number];

/** The form of 1 query value: an integer and its digit count, a literal `view`, or a length and character classes. */
export type ValueForm =
  | { form: 'integer'; digits: number }
  | { form: 'literal'; value: string }
  | { form: 'text'; length: number; classes: string };

export type ValueForms = Partial<Record<FormParam, ValueForm>>;

/** The character classes of a value, never the value: `letters`, `digits`, `symbols`, joined by commas. */
function charClasses(value: string): string {
  const classes = [
    ...(/[A-Za-z]/.test(value) ? ['letters'] : []),
    ...(/\d/.test(value) ? ['digits'] : []),
    ...(/[^A-Za-z0-9]/.test(value) ? ['symbols'] : []),
  ];
  return classes.join(',') || 'none';
}

const textForm = (value: string): ValueForm => ({ form: 'text', length: value.length, classes: charClasses(value) });

function valueForm(name: FormParam, value: string): ValueForm {
  if (name === 'syncState') return textForm(value);
  if ((name === 'pageSize' || name === 'startTime') && /^\d{1,20}$/.test(value))
    return { form: 'integer', digits: value.length };
  // A `view` made only of letters, digits and `| , _ -`, at most 80 characters, that the redaction check accepts.
  if (name === 'view' && /^[A-Za-z0-9|,_-]{1,80}$/.test(value) && textReason(value) === null)
    return { form: 'literal', value };
  return textForm(value);
}

/**
 * The value forms of `pageSize`, `startTime`, `view` and `syncState` in a history request address (item 2 of the third
 * run): an integer as its digit count; a `view` literally when it is made only of letters, digits and `| , _ -`, is at
 * most 80 characters and passes the redaction check, else its length and character classes; `syncState` only as its
 * length and character classes. The first value of each parameter counts. No other parameter is read.
 */
export function queryValueForms(url: string | URL): ValueForms {
  let parsed: URL;
  try {
    parsed = new URL(String(url));
  } catch {
    return {};
  }
  const out: ValueForms = {};
  for (const name of FORM_PARAMS) {
    const value = parsed.searchParams.get(name);
    if (value !== null) out[name] = valueForm(name, value);
  }
  return out;
}

/**
 * The value forms of every query parameter of an older-page link: `queryValueForms` for its `FORM_PARAMS`, and for each
 * other name an integer as its digit count, else its length and character classes. Never a raw value.
 */
export function linkValueForms(url: URL): Record<string, ValueForm> {
  const out: Record<string, ValueForm> = { ...queryValueForms(url) };
  for (const name of new Set(url.searchParams.keys())) {
    if ((FORM_PARAMS as readonly string[]).includes(name)) continue;
    const value = url.searchParams.get(name)!;
    out[isSafeName(name) ? name : '<key>'] = /^\d{1,20}$/.test(value)
      ? { form: 'integer', digits: value.length }
      : textForm(value);
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

// ---------------------------------------------------------------------------------------------------------------------
// Requests

// The history read guard and the request changes moved to the production history client (design decision 8). The
// diagnosis uses the same owners, so its reads pass the same guard.
export {
  changedUrl,
  clearTeamsClientStores,
  COLD_STORAGE_TYPES,
  guardHistoryRead,
  HISTORY_QUERY,
  historyRequestChange,
  isChatServiceRequest,
  linkRequestChange,
  type ColdPage,
} from '../../../src/connectors/teams/browser/client';

/**
 * What the diagnosis observes: a GET of the Teams client under the chat-service root. That is a history request
 * (`…/conversations/<id>/messages`) when the client sends one, or else the client's direct-conversation lookup
 * (`…/conversations/<id>?view=…`), which the people search of the self-chat step causes (third real run, 2026-12-14).
 */
export const CHAT_SERVICE_MATCH = {
  method: 'GET',
  pathPattern: '^/api/chatsvc/[a-z0-9-]+/v1/users/me/conversations/[^/]+',
} as const satisfies RequestMatch;

/** A history request of a dedicated worker: evidence for `page-auth-differs` only (`cold-page-read`). */
const WORKER_MESSAGES_MATCH = {
  method: 'GET',
  pathPattern: '^/api/chatsvc/[a-z0-9-]+/v1/users/me/conversations/[^/]+/messages$',
} as const satisfies RequestMatch;

/**
 * What the `cold-page-read` step observes: a GET that the PAGE itself sends under the chat-service user root, the user
 * properties or 1 conversation. After a cold load the page sent `GET …/users/ME/properties` once (cold census,
 * 2026-12-15); on a warm load it sent no chat-service request.
 */
export const PAGE_CHAT_SERVICE_MATCH = {
  method: 'GET',
  pathPattern: '^/api/chatsvc/[a-z0-9-]+/v1/users/me/(properties|conversations/[^/]+)',
} as const satisfies RequestMatch;

/** The names in `HISTORY_QUERY` whose value is assumed, not recorded. */
export const HISTORY_QUERY_ASSUMED: readonly string[] = Object.freeze(['pageSize']);
/**
 * `cold-page-read`: the page size of the chosen chat's first page and of the channel read. A conversation with more
 * messages gives a partial answer, so the answer shows the paging shape (the real run of 15 December 2026 read a chat
 * of 11 messages with `pageSize=200` and got no older-page link).
 */
export const PAGING_PAGE_SIZE = 5;
// The wait before the second unread comparison (`UNREAD_SETTLE_MS`) is shared with the read-safety proof.

/** The kind of a read-marker write that the Teams page itself sends: on the self-chat, on another conversation. */
export function markerWriteKind(method: string, url: string): 'self' | 'other' | null {
  if (['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase())) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.origin !== TEAMS_ORIGIN) return null;
  let text: string;
  try {
    text = decodeURIComponent(parsed.pathname + parsed.search).toLowerCase();
  } catch {
    text = (parsed.pathname + parsed.search).toLowerCase();
  }
  if (!/\/properties(\/|\?|$)|consumptionhorizon|readreceipt|markasread/.test(text)) return null;
  return text.includes(`/${TEAMS_SELF_CHAT}/`) ? 'self' : 'other';
}

// ---------------------------------------------------------------------------------------------------------------------
// Answers

const typeName = (value: unknown): string =>
  value === null ? 'null' : Array.isArray(value) ? `array(${value.length})` : typeof value;

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

const fields = (value: Record<string, unknown>): Array<{ name: string; type: string }> =>
  Object.keys(value)
    .sort()
    .map((name) => ({ name: isSafeName(name) ? name : '<key>', type: typeName(value[name]) }));

function metadataOf(json: unknown): { name: string; value: Record<string, unknown> } | null {
  const top = asRecord(json);
  if (!top) return null;
  const found = Object.keys(top).filter((name) => isSafeName(name) && /metadata/i.test(name) && asRecord(top[name]));
  return found.length === 1 ? { name: found[0]!, value: asRecord(top[found[0]!])! } : null;
}

export type OlderLink =
  | { field: string; metadata: string; url: URL; queryNames: string[]; path: string }
  | { check: string; linkFields?: string[] };

/** The link to the older page in the answer's metadata object: same origin, same conversation, an older-page name. */
export function olderPageLink(json: unknown, requestUrl: string): OlderLink {
  const metadata = metadataOf(json);
  if (!metadata) return { check: 'metadata-object' };
  const conversation = historyConversation(requestUrl);
  const links: Array<{ field: string; url: URL }> = [];
  for (const [field, value] of Object.entries(metadata.value)) {
    if (typeof value !== 'string' || !isSafeName(field)) continue;
    try {
      links.push({ field, url: new URL(value) });
    } catch {
      // Not an address.
    }
  }
  const linkFields = links.map((l) => l.field).sort();
  const older = links.filter((l) => /backward|older|prev|next/i.test(l.field));
  if (older.length !== 1) return { check: 'older-page-link', linkFields };
  const { field, url } = older[0]!;
  if (url.origin !== TEAMS_ORIGIN) return { check: 'older-page-link-origin', linkFields };
  if (conversation === null || historyConversation(url.href) !== conversation)
    return { check: 'older-page-link-conversation', linkFields };
  return {
    field,
    metadata: metadata.name,
    url,
    queryNames: [...new Set(url.searchParams.keys())].map((n) => (isSafeName(n) ? n : '<key>')).sort(),
    path: maskPath(url.pathname + url.search),
  };
}

interface PageFacts {
  count: number;
  oldestAgeDays: number | null;
  /** The time of the oldest message in milliseconds. Never reported. */
  oldest: number | null;
  ids: Set<string>;
  foreign: boolean;
}

/** The compose time of a message in milliseconds, or NaN. */
const messageTime = (m: Record<string, unknown>): number =>
  typeof m.composetime === 'string'
    ? Date.parse(m.composetime)
    : typeof m.originalarrivaltime === 'string'
      ? Date.parse(m.originalarrivaltime)
      : NaN;

/** The id fields whose form the paging facts keep. */
const ID_FIELDS = ['id', 'sequenceId'] as const;

export interface PagingFacts {
  /** True when the first message is newer than the last; null with fewer than 2 dated messages or equal times. */
  newestFirst: boolean | null;
  /** For `id` and `sequenceId`: the value types and the digit counts. Never a value. */
  ids: Array<{ field: string; types: string[]; digits: number[] }>;
}

/** The order of the messages of an answer and the forms of their id fields: booleans, types and digit counts only. */
export function pagingFacts(json: unknown): PagingFacts {
  const messages = ((asRecord(json)?.messages as unknown[] | undefined) ?? []).flatMap((m) => {
    const r = asRecord(m);
    return r ? [r] : [];
  });
  const times = messages.map(messageTime).filter(Number.isFinite);
  const first = times[0];
  const last = times.at(-1);
  const newestFirst =
    times.length < 2 || first === undefined || last === undefined || first === last ? null : first > last;
  return {
    newestFirst,
    ids: ID_FIELDS.map((field) => {
      const types = new Set<string>();
      const digits = new Set<number>();
      for (const m of messages) {
        const value = m[field];
        types.add(value === undefined ? 'undefined' : typeName(value));
        if (typeof value === 'string' || typeof value === 'number') digits.add(digitCount(String(value)));
      }
      return { field, types: [...types].sort(), digits: [...digits].sort((a, b) => a - b) };
    }),
  };
}

/** True when the metadata's `lastCompleteSegmentStartTime` is after the oldest message; null when unknown. */
function segmentStartAfterOldest(json: unknown, oldest: number | null): boolean | null {
  const start = metadataOf(json)?.value.lastCompleteSegmentStartTime;
  return typeof start === 'number' && Number.isFinite(start) && oldest !== null ? start > oldest : null;
}

function pageFacts(json: unknown, conversation: string, now: number): PageFacts {
  const messages = (asRecord(json)?.messages as unknown[] | undefined) ?? [];
  const ids = new Set<string>();
  let oldest = Infinity;
  let foreign = false;
  for (const raw of messages) {
    const m = asRecord(raw);
    if (!m) continue;
    if (typeof m.id === 'string' || typeof m.id === 'number') ids.add(String(m.id));
    const at = messageTime(m);
    if (Number.isFinite(at)) oldest = Math.min(oldest, at);
    const named = m.conversationid ?? m.conversationId;
    if (typeof named === 'string' && named !== conversation && !named.startsWith(`${conversation};`)) foreign = true;
  }
  return {
    count: messages.length,
    oldestAgeDays: Number.isFinite(oldest) ? Math.floor((now - oldest) / 86400000) : null,
    oldest: Number.isFinite(oldest) ? oldest : null,
    ids,
    foreign,
  };
}

/** Field names whose value can name a reply's root post. */
const ROOT_FIELD = /parent|root|reply|thread|conversation/i;

export interface ReplyRootField {
  field: string;
  type: string;
  forms: string[];
  /** Messages whose value names the message itself. */
  ownId: number;
  /** Messages whose value names another message of the page. */
  otherIdInPage: number;
  none: number;
}

/** How a channel reply names its root post (task 1.4): field names, forms and counts only. */
export function replyRootForms(json: unknown): { replies: number; fields: ReplyRootField[] } {
  const messages = ((asRecord(json)?.messages as unknown[] | undefined) ?? []).flatMap((m) => {
    const r = asRecord(m);
    return r ? [r] : [];
  });
  const ids = new Set(
    messages.flatMap((m) => (typeof m.id === 'string' || typeof m.id === 'number' ? [String(m.id)] : [])),
  );
  const names = (value: string, id: string): boolean =>
    value === id || value.endsWith(`=${id}`) || value.endsWith(`/${id}`) || value.endsWith(`;${id}`);
  const stats = new Map<string, ReplyRootField & { formSet: Set<string> }>();
  const replies = new Set<number>();
  messages.forEach((m, index) => {
    const own = String(m.id ?? '');
    const candidates: Array<[string, unknown]> = Object.entries(m).filter(([k]) => ROOT_FIELD.test(k));
    const properties = asRecord(m.properties);
    if (properties)
      for (const [k, v] of Object.entries(properties)) if (ROOT_FIELD.test(k)) candidates.push([`properties.${k}`, v]);
    for (const [field, value] of candidates) {
      if (!field.split('.').every(isSafeName)) continue;
      if (typeof value !== 'string' && typeof value !== 'number') continue;
      const text = String(value);
      const entry = stats.get(field) ?? {
        field,
        type: typeof value,
        forms: [],
        formSet: new Set<string>(),
        ownId: 0,
        otherIdInPage: 0,
        none: 0,
      };
      if (entry.formSet.size < 5) entry.formSet.add(idForm(text));
      if (own && names(text, own)) entry.ownId++;
      else if ([...ids].some((id) => id !== own && names(text, id))) {
        entry.otherIdInPage++;
        replies.add(index);
      } else entry.none++;
      stats.set(field, entry);
    }
  });
  return {
    replies: replies.size,
    fields: [...stats.values()]
      .map(({ formSet, ...rest }) => ({ ...rest, forms: [...formSet].sort() }))
      .sort((a, b) => a.field.localeCompare(b.field)),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The conversation store (unread position)

// The reader of the conversation store is shared with the read-safety proof of the history import.
export {
  teamsUnreadPositions as conversationStoreFacts,
  unreadStoreReady,
  type ChoiceBasis,
  type PartForm,
  type PositionField,
  type StoreFacts,
} from '../../../src/connectors/teams/teamsCache';
import {
  compareFields,
  settleBaseline as settleStoreBaseline,
  UNREAD_SETTLE_MS,
  waitForStore,
} from '../../../src/connectors/teams/readSafety';
import {
  teamsUnreadPositions,
  type PartForm,
  type PositionField,
  type StoreFacts,
} from '../../../src/connectors/teams/teamsCache';

/** Compare the whole sample in memory. The command can report counts only. */
export async function checkReadPositions(
  read: () => Promise<{ signature: string; verified: number }>,
  identity: () => Promise<boolean>,
  wrote: () => boolean,
  wait: () => Promise<void>,
) {
  let prior: string | undefined;
  for (let round = 0; round < 5; round++) {
    if (wrote()) throw Error('teams-marker');
    if (!(await identity())) throw Error('teams-identity');
    const sample = await read();
    if (!(await identity())) throw Error('teams-identity');
    if (wrote()) throw Error('teams-marker');
    if (prior === sample.signature) return { stable: true, verified: sample.verified };
    prior = sample.signature;
    await wait();
  }
  return { stable: false, verified: 0 };
}

export async function diagnoseReadPositions(session: BrowserSession, signal: AbortSignal) {
  const origins = session.origins('microsoft');
  if (origins.app.teams !== TEAMS_ORIGIN) throw Error('teams-unavailable');
  return session.withAccountPage<Record<string, boolean | number>>(
    { provider: 'microsoft', accountKey: 'identity-check' },
    async (page) => {
      const outlook = await readSignedInIdentity(page, 'microsoft', origins, { compareMicrosoftObject: true });
      if (outlook.kind !== 'signed-in' || !outlook.identity.tenant || !outlook.identity.microsoftObjectId)
        return { outlook_principal: false };
      const { accountKey, label: address, tenant, microsoftObjectId: objectId } = outlook.identity;
      const { startCensusTap } = await import('./requestCensus');
      let wrote = false;
      const watch = await startCensusTap(page as unknown as CensusPage, TEAMS_ORIGIN, {
        onRequest: ({ method, url }) => {
          if (markerWriteKind(method, url)) wrote = true;
        },
      });
      try {
        const member = await openTeamsMemberPage(page, { accountKey, address, tenant, objectId }, signal);
        try {
          return await checkReadPositions(
            async () => {
              const now = Date.now();
              const { samples = [] } = await page.evaluate(teamsUnreadPositions, {
                tenant,
                objectId,
                ids: [],
                sampleChats: { selected: [], from: inboxReadBounds(now).from },
              });
              return {
                signature: JSON.stringify(samples),
                verified: samples.filter((s) => verifyChatPosition(s, s, now)).length,
              };
            },
            async () => !!(await member.identity()),
            () => wrote,
            () => new Promise((resolve) => setTimeout(resolve, 2000)),
          );
        } finally {
          await member.close();
        }
      } finally {
        await watch.stop();
      }
    },
    signal,
  );
}

/** True when both reads hold the same unread-position fields with the same values. */
export function samePosition(before: readonly PositionField[], after: readonly PositionField[]): boolean {
  if (!before.length || before.length !== after.length) return false;
  return before.every((b) => after.some((a) => a.path === b.path && a.digest === b.digest));
}

/** How 1 text field of an unread position changed, part by part: counts and forms only, never a value. */
export interface PartChange {
  /** The number of `;`-separated parts before and after. */
  before: number;
  after: number;
  /** Up to `PART_LIMIT` parts: whether each changed and its form before and after (null: no such part). */
  parts: Array<{ changed: boolean; before: PartForm | null; after: PartForm | null }>;
}

export const PART_LIMIT = 8;
const CLASSES = /^(none|(letters|digits|symbols)(,(letters|digits|symbols)){0,2})$/;

/** A part form from the page, rebuilt from its numbers and its character classes only. */
function safeForm(form: PartForm): PartForm {
  if (form.form === 'integer') return { form: 'integer', digits: Number(form.digits) || 0 };
  return {
    form: 'text',
    length: Number(form.length) || 0,
    classes: typeof form.classes === 'string' && CLASSES.test(form.classes) ? form.classes : 'unknown',
  };
}

/**
 * The part-wise change of 1 text field (`consumptionhorizon` is commonly 3 parts joined by `;`): the part counts, and
 * for each part whether its digest changed and its form. Null when either read has no parts.
 */
export function partChanges(before: PositionField, after: PositionField): PartChange | null {
  if (!before.parts || !after.parts) return null;
  const length = Math.min(PART_LIMIT, Math.max(before.parts.length, after.parts.length));
  return {
    before: before.parts.length,
    after: after.parts.length,
    parts: Array.from({ length }, (_, index) => {
      const b = before.parts![index];
      const a = after.parts![index];
      return {
        changed: !b || !a || b.digest !== a.digest,
        before: b ? safeForm(b.form) : null,
        after: a ? safeForm(a.form) : null,
      };
    }),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The cold census

// The cold clear of the Teams client stores is `clearTeamsClientStores` of the production history client
// (`src/connectors/teams/browser/client.ts`). Only the gate's isolated test profile reaches it from here.

// ---------------------------------------------------------------------------------------------------------------------
// The run

/** The run stopped at a check: an unexpected shape, status or state. */
export class DiagnoseStop extends Error {
  constructor(readonly check: string) {
    super(check);
    this.name = 'DiagnoseStop';
  }
}

export interface DiagnoseDeps {
  now(): number;
  /**
   * Opens Teams, verifies the member, opens the self-chat and returns the first observed history GET, with the context
   * that sent it: a dedicated worker of the page, or the page.
   */
  observe(): Promise<ObservedClientRequest>;
  /** `callInWorker` in the worker of the observation, or `callInPage` for a request that the page sent. */
  call(observed: ObservedClientRequest, change: RequestChange): Promise<InPageResponse>;
  /** True while the Teams member identity still matches the Outlook principal. */
  identity(): Promise<boolean>;
  /** `conversationStoreFacts` in the page. */
  store(ids: string[] | null): Promise<StoreFacts>;
  /**
   * Read-marker writes that the Teams client sent so far, from the page, its dedicated workers, the shared workers and
   * the service worker. `sources` counts the writes for another conversation by sending context.
   */
  markerWrites(): MarkerWrites;
  /** The dedicated workers since the observer was armed. */
  workers?(): WorkerStats | null;
  /** Why each worker was not armed at start, who started it, and what the observers missed (`workerArming`). */
  workerArming?(): Promise<WorkerArming | null>;
  /**
   * After `observe` failed: the last stage of its trigger that started (`done` when the trigger finished) and the page
   * `fetch`/XHR calls that the page observer recorded in the current document (null: no observer there).
   */
  observeWindow?(): Promise<{ triggerStage: string; pageCalls: number | null }>;
  /** The `request-census` step (`requestCensus.ts`). It sends nothing. */
  census?(): Promise<RequestCensus>;
  /**
   * The first part of the `cold-census` step: clears the Teams origin's client stores in the isolated check profile
   * (`clearTeamsClientStores`) and returns the storage types that it cleared.
   */
  clearStores?(): Promise<string[]>;
  /**
   * The `cold-page-read` step: with the page observer armed before the Teams document loads (and its retention for
   * `PAGE_CHAT_SERVICE_MATCH`), loads Teams, opens the self-chat and returns the first page-sent GET that matches
   * `PAGE_CHAT_SERVICE_MATCH`. It never observes a worker.
   */
  observePage?(): Promise<ObservedPageRequest>;
  /** The status of the answer that the page got for the observed page request; null when unknown. */
  observedStatus?(observed: ObservedRequest): Promise<number | null>;
  /** The header NAMES of a messages request that a dedicated worker sent in the run's window, or null for none. */
  workerMessageHeaders?(): Promise<string[] | null>;
  /** Waits `ms` between 2 reads of the conversation store. Default: a timer. */
  wait?(ms: number): Promise<void>;
}

// The bounded wait for the conversation store (`STORE_WAIT_ATTEMPTS`, `STORE_WAIT_MS`), the cold steps' baseline
// (`BASELINE_WAIT_MS`, `BASELINE_ROUNDS`, then `store-not-settled`) and the field comparison are shared with the
// read-safety proof of the history import (`src/connectors/teams/readSafety.ts`).
export {
  BASELINE_ROUNDS,
  BASELINE_WAIT_MS,
  STORE_WAIT_ATTEMPTS,
  STORE_WAIT_MS,
  UNREAD_SETTLE_MS,
} from '../../../src/connectors/teams/readSafety';
/** `cold-store-drift`: the wait of a full read run (3 reads, each with its settle wait), with no read. */
export const DRIFT_WAIT_MS = 3 * UNREAD_SETTLE_MS;

export interface MarkerWrites {
  self: number;
  other: number;
  sources?: Partial<Record<TapSource, number>>;
}

export interface DiagnoseOptions {
  /** Run only this step. */
  only?: DiagnoseStep;
}

/**
 * 1 unread comparison: the conversation's unread-position fields read again at once after a read (`elapsedMs` after
 * it), and again after `settleMs`. Paths, types and booleans only.
 */
export interface UnreadCheck {
  read: string;
  conversation: 'chat' | 'channel';
  elapsedMs: number;
  settleMs: number;
  /** The cold steps: the number of controls (conversations that the run never reads) compared with it. */
  controls?: number;
  /** The cold steps: whether the last message of the read conversation changed after the settle wait (null: unknown). */
  newMessage?: boolean | null;
  /** `unchangedAfterSettle` is null when the second read of the store failed. */
  fields: Array<{
    path: string;
    type: string;
    unchangedAtOnce: boolean;
    unchangedAfterSettle: boolean | null;
    /** The cold steps: the read conversation changed at once or after the settle wait. */
    testChanged?: boolean;
    /** The cold steps: how many controls changed on this path, at once or after the settle wait. */
    controlsChanged?: number;
    /** The cold steps, a text field that changed: its parts, as counts and forms. */
    parts?: PartChange;
  }>;
}

interface AnswerSummary {
  status: number;
  topLevel?: Array<{ name: string; type: string }>;
  metadataName?: string | null;
  metadataFields?: Array<{ name: string; type: string }>;
  messageCount?: number;
  shape?: Shape;
}

export interface DiagnoseReport {
  version: 1;
  /** The check that stopped the run, or null when every step passed. */
  stoppedAt: string | null;
  errorName?: string;
  /**
   * Every request that this run sent: method, masked path, the context that sent it, the status of the answer and
   * whether a 200 answer matched the history envelope (`parseTeamsPage`; null when no 200 answer came).
   */
  requests: Array<{
    method: 'GET';
    path: string;
    status: number | null;
    envelope: boolean | null;
    context: ObservedClientRequest['context'];
    /** The number of messages in a 200 answer, when it has a message list. */
    count?: number;
  }>;
  /** The named reason of a failure (the code of the error), when it has one. */
  failureReason?: string;
  /** How many times the run observed again because the worker of the observation had ended. */
  reobserved?: number;
  /** The dedicated workers since the observer was armed. */
  workers?: WorkerStats;
  /** Why each worker was not armed at start, who started it, and what the observers missed. Counts only. */
  workerArming?: WorkerArming;
  /**
   * The query of the history reads: the observed history request's own query names (without its page position), or
   * `HISTORY_QUERY`, the client's first-page query, when the observation was a lookup or the properties request. Its
   * `assumed` names have an assumed value.
   */
  historyQuery?:
    { source: 'observed'; names: string[] } | { source: 'client'; values: Record<string, string>; assumed: string[] };
  /** `cold-page-read`: the bounded wait for the conversation store to fill again after the cold load. */
  storeWait?: { attempts: number; ready: boolean };
  /**
   * The cold steps: the baseline before any read. The snapshots it took, whether 2 consecutive ones were identical,
   * the number of chosen conversations and of controls among them, and per field path how many conversations changed
   * during the baseline.
   */
  baseline?: {
    rounds: number;
    settled: boolean;
    conversations: number;
    controls: number;
    changed: Array<{ path: string; conversations: number }>;
  };
  /**
   * `cold-store-drift`: the comparison after `DRIFT_WAIT_MS` with no read. Per field path, how many of the chosen
   * conversations changed, and how many got a new last message.
   */
  drift?: {
    waitMs: number;
    conversations: number;
    fields: Array<{ path: string; type: string; changed: number }>;
    newMessages: number;
  };
  /**
   * `cold-page-read`, stop `page-auth-differs`: the observed page request was answered 200 and its repeat 401 or 403.
   * The status and the header NAMES of the observed request, and of a worker messages request of the window (null for
   * none). Never a header value.
   */
  pageAuth?: {
    observed: { status: number; headerNames: string[] };
    repeat: { status: number };
    worker: { headerNames: string[] } | null;
  };
  /** When the observation failed: how far its trigger got and how many page calls the page observer saw. */
  observeWindow?: { triggerStage: string; triggerDone: boolean; pageCalls: number | null };
  /** The `request-census` step, or the class name of the error that ended it. */
  census?: RequestCensus | { failed: string };
  /** The `cold-census` step: the storage types of the Teams origin that it cleared before the census. */
  cold?: { cleared: string[] };
  observed?: {
    method: string;
    /**
     * `messages`: a history request of the client; `lookup`: another chat-service request about 1 conversation;
     * `properties`: the user properties request.
     */
    kind: 'messages' | 'lookup' | 'properties';
    /** `cold-page-read`: the status of the answer that the page got for the observed request (null when unknown). */
    status?: number | null;
    path: string;
    conversationForm: string;
    /** For a history request of the client: the value forms of `FORM_PARAMS` (`queryValueForms`). */
    valueForms?: ValueForms;
    queryNames: string[];
    headerNames: string[];
    /** The context that sent the request. */
    context: ObservedClientRequest['context'];
    /** The worker that sent it: its masked script path and whether the observer was there before its first request. */
    worker?: { path: string; armedAtStart: boolean; requestsBeforeArm: number; observerBeforeFirstRequest: boolean };
  };
  self?: AnswerSummary;
  store?: Omit<StoreFacts, 'chat' | 'channel' | 'picks' | 'controls' | 'lastMessages'> & {
    controlChats?: number;
    controlChannels?: number;
  };
  chat?: {
    conversationForm: string;
    removedQueryNames: string[];
    /** `cold-page-read`: the page size of the first page (`PAGING_PAGE_SIZE`). */
    pageSize?: number;
    first?: { status: number; count?: number; oldestAgeDays?: number | null; paging?: PagingFacts };
    firstAnswer?: AnswerSummary;
    /**
     * The older-page link: its field, path form, query names and value forms (`linkValueForms`). Without one: the
     * address-valued metadata fields and the check that failed; for `cold-page-read` also the metadata fields and types
     * and whether `lastCompleteSegmentStartTime` is after the oldest message of the answer.
     */
    olderLink?:
      | { field: string; metadata: string; queryNames: string[]; path: string; valueForms: Record<string, ValueForm> }
      | {
          linkFields: string[];
          check?: string;
          metadataFields?: Array<{ name: string; type: string }>;
          segmentStartAfterOldest?: boolean | null;
        };
    older?: { status: number; count?: number; oldestAgeDays?: number | null; paging?: PagingFacts };
    overlap?: boolean;
  };
  unread?: { fields: Array<{ path: string; type: string }>; unchanged: boolean };
  /** The unread comparison after each read of a conversation other than the self-chat, in the order of the reads. */
  unreadChecks?: UnreadCheck[];
  /** The final comparison after a stop failed: the class name of its error. */
  unreadChecksFailed?: string;
  channel?:
    | { found: false }
    | {
        found: true;
        conversationForm: string;
        status: number;
        /** `cold-page-read`: the page size of the channel read (`PAGING_PAGE_SIZE`). */
        pageSize?: number;
        count?: number;
        replies?: number;
        replyRoot?: ReplyRootField[];
        answer?: AnswerSummary;
        paging?: PagingFacts;
        unreadUnchanged?: boolean;
      };
  markerWrites?: MarkerWrites;
}

const safePath = (path: string): string =>
  path
    .split('.')
    .map((part) => (isSafeName(part) ? part : '<key>'))
    .join('.');

function summary(response: InPageResponse): AnswerSummary {
  const top = asRecord(response.json);
  if (!top)
    return { status: response.status, shape: redactShape(response.json ?? (response.text === null ? null : 'text')) };
  const metadata = metadataOf(top);
  const messages = top.messages;
  return {
    status: response.status,
    topLevel: fields(top),
    metadataName: metadata?.name ?? null,
    metadataFields: metadata ? fields(metadata.value) : [],
    ...(Array.isArray(messages) ? { messageCount: messages.length } : {}),
    shape: redactShape(top, 4),
  };
}

const safeName = (name: string): string => (isSafeName(name) ? name : '<key>');

/** A read whose unread comparison is due: the conversation, its position before the reads, and when it was sent. */
interface PendingUnread {
  read: string;
  conversation: 'chat' | 'channel';
  id: string;
  before: PositionField[];
  sentAt: number;
}

const errorClass = (error: unknown): string =>
  error instanceof Error && isSafeName(error.name) ? error.name : 'Error';

/** The fixed code of a named error (`worker-gone`, `worker-request-not-observable`), or undefined. */
const errorCode = (error: unknown): string | undefined => {
  const code = error instanceof Error ? (error as Error & { code?: unknown }).code : undefined;
  return typeof code === 'string' && /^[a-z][a-z-]{0,39}$/.test(code) && isSafeName(code) ? code : undefined;
};

/** A worker script address as a masked path; a `blob:` worker has none. */
const workerPath = (url: string): string => {
  if (url.startsWith('blob:')) return '<blob>';
  try {
    return maskPath(new URL(url).pathname);
  } catch {
    return '<path>';
  }
};

/**
 * Tasks 1.1 to 1.4 against `deps`. Returns the report; a stop is recorded in `stoppedAt`, never thrown. When the
 * observation fails, it records how far the trigger got and runs the request census (`deps.census`), which sends
 * nothing. `o.only: 'request-census'` runs the census alone.
 */
export async function diagnoseTeamsHistory(
  deps: DiagnoseDeps,
  tenant: string,
  o: DiagnoseOptions = {},
): Promise<DiagnoseReport> {
  const report: DiagnoseReport = { version: 1, stoppedAt: null, requests: [] };
  const recordWorkers = (): void => {
    const stats = deps.workers?.();
    if (stats) report.workers = { ...stats };
  };
  const stop = (check: string): never => {
    throw new DiagnoseStop(check);
  };
  /** The census, recorded in the report. False when it failed; its class name is recorded then. */
  const census = async (): Promise<boolean> => {
    if (!deps.census) return true;
    try {
      report.census = await deps.census();
      return true;
    } catch (error) {
      report.census = { failed: errorClass(error) };
      return false;
    }
  };
  const noMarkerWrites = (): void => {
    const writes = deps.markerWrites();
    report.markerWrites = { self: writes.self, other: writes.other, sources: { ...writes.sources } };
    if (writes.other > 0) stop('read-marker-write');
  };
  const verified = async (): Promise<void> => {
    if (!(await deps.identity())) stop('identity');
  };
  let observed: ObservedClientRequest;
  /** Records the observation: shapes only, and the context that sent it. */
  const describeObserved = (request: ObservedClientRequest): void => {
    const url = new URL(request.url);
    const segment = CHAT_SERVICE_PATH.exec(url.pathname)?.[3];
    let conversation: string | null = null;
    try {
      conversation = segment === undefined ? null : decodeURIComponent(segment);
    } catch {
      conversation = null;
    }
    const { kind, removed } = historyRequestChange(request.url, TEAMS_SELF_CHAT);
    const queryNames = [...new Set(url.searchParams.keys())].map(safeName).sort();
    report.historyQuery =
      kind === 'messages'
        ? { source: 'observed', names: queryNames.filter((name) => !removed.includes(name)) }
        : { source: 'client', values: { ...HISTORY_QUERY }, assumed: [...HISTORY_QUERY_ASSUMED] };
    report.observed = {
      method: request.method,
      kind,
      path: maskPath(url.pathname + url.search),
      conversationForm: conversation === null ? '<none>' : idForm(conversation),
      ...(kind === 'messages' ? { valueForms: queryValueForms(url) } : {}),
      queryNames,
      headerNames: [...request.headerNames].map((n) => (isSafeName(n) ? n : '<key>')).sort(),
      context: request.context,
      ...(request.context === 'dedicated-worker'
        ? {
            worker: {
              path: workerPath(request.worker.url),
              armedAtStart: request.worker.armedAtStart,
              requestsBeforeArm: request.worker.requestsBeforeArm,
              observerBeforeFirstRequest: request.worker.armedAtStart || request.worker.requestsBeforeArm === 0,
            },
          }
        : {}),
    };
  };
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  /** The reads that were sent and whose unread comparison is not made yet. */
  const pending: PendingUnread[] = [];
  /**
   * The cold steps: the settled baseline of the chosen conversations, and the controls among them that the run never
   * reads. Null in the other routes.
   */
  let baseline: {
    picks: Record<string, PositionField[]>;
    lastMessages: Record<string, string>;
    controls: string[];
  } | null = null;
  /**
   * The unread comparison of the pending reads: reads their conversations' unread-position fields at once, then again
   * after `UNREAD_SETTLE_MS`, and records each field against the position before the reads. With a baseline it also
   * compares every control with its baseline and counts per field path the controls that changed. Returns `unchanged`
   * when no field of a read conversation changed, `changed` when a field changed on a path where no control changed
   * (the read is the likely cause), and `noisy` when each changed path also changed in a control. It never stops the
   * run; the caller does.
   */
  const compareUnread = async (): Promise<'unchanged' | 'changed' | 'noisy'> => {
    const due = pending.splice(0);
    if (!due.length) return 'unchanged';
    const controls = baseline?.controls ?? [];
    const ids = [...new Set([...due.map((d) => d.id), ...controls])];
    const atOnce = await deps.store(ids);
    const comparedAt = deps.now();
    await wait(UNREAD_SETTLE_MS);
    const settled = await deps.store(ids).catch(() => null);
    /** Per field path: its type and how many controls changed on it, at once or after the settle wait. */
    const controlChanges = new Map<string, { type: string; count: number }>();
    for (const id of controls) {
      const before = baseline?.picks[id] ?? [];
      const first = compareFields(before, atOnce.picks[id] ?? []);
      const second = settled ? compareFields(before, settled.picks[id] ?? []) : null;
      for (const path of new Set([...first.keys(), ...(second?.keys() ?? [])])) {
        const entry = controlChanges.get(path) ?? {
          type: first.get(path)?.type ?? second?.get(path)?.type ?? 'unknown',
          count: 0,
        };
        if (first.get(path)?.unchanged === false || second?.get(path)?.unchanged === false) entry.count++;
        controlChanges.set(path, entry);
      }
    }
    const checks: UnreadCheck[] = due.map((d) => {
      const first = compareFields(d.before, atOnce.picks[d.id] ?? []);
      const second = settled ? compareFields(d.before, settled.picks[d.id] ?? []) : null;
      const paths = [
        ...new Set([...first.keys(), ...(second?.keys() ?? []), ...(baseline ? controlChanges.keys() : [])]),
      ];
      const lastBefore = baseline?.lastMessages[d.id];
      const lastAfter = settled?.lastMessages?.[d.id];
      return {
        read: d.read,
        conversation: d.conversation,
        elapsedMs: Math.max(0, comparedAt - d.sentAt),
        settleMs: UNREAD_SETTLE_MS,
        ...(baseline
          ? {
              controls: controls.length,
              newMessage: lastBefore === undefined || lastAfter === undefined ? null : lastBefore !== lastAfter,
            }
          : {}),
        fields: paths.map((path) => {
          // A path that is in neither the position before nor this read did not change in it.
          const unchangedAtOnce = first.get(path)?.unchanged ?? true;
          const unchangedAfterSettle = second ? (second.get(path)?.unchanged ?? true) : null;
          const field: UnreadCheck['fields'][number] = {
            path: safePath(path),
            type: first.get(path)?.type ?? second?.get(path)?.type ?? controlChanges.get(path)?.type ?? 'unknown',
            unchangedAtOnce,
            unchangedAfterSettle,
          };
          if (!baseline) return field;
          field.testChanged = !unchangedAtOnce || unchangedAfterSettle === false;
          field.controlsChanged = controlChanges.get(path)?.count ?? 0;
          if (field.testChanged) {
            // The parts of a changed text field, against the read in which it differs (the later one first).
            const latest = settled && second?.get(path)?.unchanged === false ? settled : atOnce;
            const b = d.before.find((f) => f.path === path);
            const a = latest.picks[d.id]?.find((f) => f.path === path);
            const parts = b && a && b.type === 'string' && a.type === 'string' ? partChanges(b, a) : null;
            if (parts) field.parts = parts;
          }
          return field;
        }),
      };
    });
    report.unreadChecks = [...(report.unreadChecks ?? []), ...checks];
    const changed = checks
      .flatMap((c) => c.fields)
      .filter((f) => !f.unchangedAtOnce || f.unchangedAfterSettle === false);
    if (!changed.length) return 'unchanged';
    return changed.some((f) => !f.controlsChanged) ? 'changed' : 'noisy';
  };
  /**
   * 1 history read in the context of the observation. `build` makes the change from the observation, so that a new
   * observation after a worker ended gets its own change. A worker that ended is observed again, at most
   * `WORKER_RETRIES` times for this read; nothing is sent from the page for a worker's request.
   */
  const read = async (
    step: string,
    build: (o: ObservedRequest) => RequestChange,
    track?: Omit<PendingUnread, 'read' | 'sentAt'>,
  ): Promise<InPageResponse> => {
    let response: InPageResponse;
    let entry: DiagnoseReport['requests'][number];
    for (let retry = 0; ; retry++) {
      const change = build(observed);
      guardHistoryRead(observed, change);
      entry = {
        method: 'GET',
        path: maskPath(new URL(changedUrl(observed.url, change)).pathname),
        status: null,
        envelope: null,
        context: observed.context,
      };
      report.requests.push(entry);
      try {
        response = await deps.call(observed, change);
        break;
      } catch (error) {
        report.errorName = errorClass(error);
        const code = errorCode(error);
        if (code) report.failureReason = code;
        if (!(error instanceof WorkerGoneError) || retry >= WORKER_RETRIES) return stop(`${step}-call`);
        // The worker of the observation ended before the request: observe again.
        try {
          observed = await deps.observe();
        } catch (again) {
          report.errorName = errorClass(again);
          const againCode = errorCode(again);
          if (againCode) report.failureReason = againCode;
          return stop(`${step}-observe-again`);
        }
        report.reobserved = (report.reobserved ?? 0) + 1;
        delete report.errorName;
        delete report.failureReason;
        if (observed.method.toUpperCase() !== 'GET') stop('observed-method');
        if (!isChatServiceRequest(observed.url)) stop('observed-path');
        describeObserved(observed);
      }
    }
    // The read was sent: its unread comparison is due, also when a check below stops the run.
    if (track) pending.push({ ...track, read: step, sentAt: deps.now() });
    entry.status = response.status;
    noMarkerWrites();
    if (response.status === 401 || response.status === 403) await pageAuthDiffers(response.status);
    if (response.status !== 200) stop(`${step}-status`);
    try {
      parseTeamsPage(response.json, tenant);
      entry.envelope = true;
    } catch {
      entry.envelope = false;
      stop(`${step}-envelope`);
    }
    const messages = asRecord(response.json)?.messages;
    if (Array.isArray(messages)) entry.count = messages.length;
    return response;
  };
  /**
   * `cold-page-read`: a page request that the page got a 200 answer for, and its repeat answered `status` (401 or
   * 403). Records the statuses and the header NAMES of the observed request and of a worker messages request of the
   * window, then stops with `page-auth-differs`. Otherwise it returns, and the read stops on its status.
   */
  const pageAuthDiffers = async (status: number): Promise<void> => {
    if (o.only !== 'cold-page-read' || observed.context !== 'page') return;
    const answered = await deps.observedStatus?.(observed).catch(() => null);
    if (answered !== 200) return;
    const names = (list: readonly string[]) => [...new Set(list.map(safeName))].sort();
    const worker = await deps.workerMessageHeaders?.().catch(() => null);
    report.pageAuth = {
      observed: { status: answered, headerNames: names(observed.headerNames) },
      repeat: { status },
      worker: worker ? { headerNames: names(worker) } : null,
    };
    stop('page-auth-differs');
  };
  /**
   * `cold-page-read`: waits until the client's conversation store is filled again: the unread-position reader finds
   * its fields and the self-chat. At most `STORE_WAIT_ATTEMPTS` reads, `STORE_WAIT_MS` apart.
   */
  const storeReady = async (): Promise<void> => {
    // A cleared client has no store at first: the reader throws until the client makes it again.
    const waited = await waitForStore(() => deps.store(null), wait);
    report.storeWait = { attempts: waited.attempts, ready: waited.ready };
    if (!waited.ready) stop('store-not-ready');
  };
  /** The unread positions before any read, and the choice of 1 unread chat, 1 channel and the controls. */
  const choose = async (): Promise<StoreFacts> => {
    await verified();
    const before = await deps.store(null);
    report.store = {
      chats: before.chats,
      channels: before.channels,
      unreadChats: before.unreadChats,
      readChats: before.readChats,
      unknownChats: before.unknownChats,
      selfChat: before.selfChat,
      fieldPaths: before.fieldPaths.map((f) => ({ path: safePath(f.path), type: f.type, count: f.count })),
      ...(before.chatBasis !== undefined ? { chatBasis: before.chatBasis } : {}),
      ...(before.chatAgeDays !== undefined ? { chatAgeDays: before.chatAgeDays } : {}),
      ...(before.channelBasis !== undefined ? { channelBasis: before.channelBasis } : {}),
      ...(before.channelAgeDays !== undefined ? { channelAgeDays: before.channelAgeDays } : {}),
      ...(before.controls
        ? { controlChats: before.controls.chats.length, controlChannels: before.controls.channels.length }
        : {}),
    };
    if (!before.fieldPaths.length) stop('unread-field');
    if (!before.chat) stop('unread-conversation');
    return before;
  };
  /**
   * The cold steps: snapshots of the chosen conversations (the chat, the channel and the controls), `BASELINE_WAIT_MS`
   * apart, until 2 consecutive snapshots are identical for every field of every conversation. Records the rounds and,
   * per field path, how many conversations changed. Stops with `store-not-settled` after `BASELINE_ROUNDS` snapshots.
   */
  const settleBaseline = async (before: StoreFacts): Promise<string[]> => {
    const controls = [...(before.controls?.chats ?? []), ...(before.controls?.channels ?? [])];
    const ids = [...new Set([before.chat!, ...(before.channel ? [before.channel] : []), ...controls])];
    const result = await settleStoreBaseline(ids, (list) => deps.store(list), wait);
    report.baseline = {
      rounds: result.rounds,
      settled: result.settled,
      conversations: ids.length,
      controls: controls.length,
      changed: [...result.changed].map(([path, which]) => ({ path: safePath(path), conversations: which.size })),
    };
    if (!result.settled) return stop('store-not-settled');
    baseline = { picks: result.last.picks, lastMessages: result.last.lastMessages ?? {}, controls };
    return ids;
  };
  const cold = o.only === 'cold-page-read' || o.only === 'cold-store-drift';
  try {
    if (o.only === 'request-census') {
      if (!(await census())) stop('request-census');
      noMarkerWrites();
      return report;
    }
    if (o.only === 'cold-census' || o.only === 'cold-census-no-chat') {
      // Clear the Teams client stores, then count what the client sends when it loads without them. Nothing is sent.
      // `cold-census-no-chat`: the census trigger loads the Teams member page only (`watchOnlyTrigger`).
      let cleared: string[] | null = null;
      try {
        cleared = deps.clearStores ? await deps.clearStores() : null;
      } catch (error) {
        report.errorName = errorClass(error);
      }
      if (cleared === null) return stop('cold-clear');
      report.cold = { cleared: cleared.map(safeName) };
      if (!(await census())) stop('request-census');
      noMarkerWrites();
      return report;
    }
    if (cold) {
      // Clear the Teams client stores, then observe the chat-service GET that the page itself sends in the cold load.
      let cleared: string[] | null = null;
      try {
        cleared = deps.clearStores ? await deps.clearStores() : null;
      } catch (error) {
        report.errorName = errorClass(error);
      }
      if (cleared === null) return stop('cold-clear');
      report.cold = { cleared: cleared.map(safeName) };
      if (!deps.observePage) return stop('observe-page-request');
      try {
        observed = await deps.observePage();
      } catch (error) {
        if (error instanceof DiagnoseStop) throw error;
        report.errorName = errorClass(error);
        const code = errorCode(error);
        if (code) report.failureReason = code;
        noMarkerWrites();
        return stop('observe-page-request');
      }
      if (observed.context !== 'page') stop('observed-context');
    } else {
      // 1.1: open the self-chat and observe 1 history request, in the worker that sent it (or the page).
      try {
        observed = await deps.observe();
      } catch (error) {
        if (error instanceof DiagnoseStop) throw error;
        // The class name and the fixed code only: a message can hold provider text.
        report.errorName = errorClass(error);
        const code = errorCode(error);
        if (code) report.failureReason = code;
        // A trigger that did not finish, an observer that saw no page call, or page calls of which none matched.
        const seen = await deps.observeWindow?.().catch(() => null);
        if (seen) {
          const triggerStage = isSafeName(seen.triggerStage) ? seen.triggerStage : 'unknown';
          report.observeWindow = { triggerStage, triggerDone: triggerStage === 'done', pageCalls: seen.pageCalls };
        }
        await census();
        if (deps.census) noMarkerWrites();
        return stop('observe-history-request');
      }
    }
    if (observed.method.toUpperCase() !== 'GET') stop('observed-method');
    if (!isChatServiceRequest(observed.url)) stop('observed-path');
    describeObserved(observed);
    noMarkerWrites();
    if (cold) {
      const status = await deps.observedStatus?.(observed).catch(() => null);
      report.observed!.status = typeof status === 'number' ? status : null;
      // c: the cleared client fills its conversation store again before any read.
      await storeReady();
      noMarkerWrites();
    }
    if (o.only === 'cold-store-drift') {
      // The control run: the same choice and baseline as the cold page read, the same wait, and no request at all.
      const ids = await settleBaseline(await choose());
      noMarkerWrites();
      await wait(DRIFT_WAIT_MS);
      const after = await deps.store(ids);
      const fieldsChanged = new Map<string, { type: string; changed: number }>();
      let newMessages = 0;
      for (const id of ids) {
        for (const [path, field] of compareFields(baseline!.picks[id] ?? [], after.picks[id] ?? [])) {
          const entry = fieldsChanged.get(path) ?? { type: field.type, changed: 0 };
          if (!field.unchanged) entry.changed++;
          fieldsChanged.set(path, entry);
        }
        const last = baseline!.lastMessages[id];
        if (last !== undefined && after.lastMessages?.[id] !== undefined && after.lastMessages[id] !== last)
          newMessages++;
      }
      report.drift = {
        waitMs: DRIFT_WAIT_MS,
        conversations: ids.length,
        fields: [...fieldsChanged].map(([path, v]) => ({ path: safePath(path), type: v.type, changed: v.changed })),
        newMessages,
      };
      noMarkerWrites();
      await verified();
      return report;
    }

    const self = await read('self', (o) => historyRequestChange(o.url, TEAMS_SELF_CHAT).change);
    report.self = summary(self);
    if (pageFacts(self.json, TEAMS_SELF_CHAT, deps.now()).foreign) stop('self-foreign-conversation');

    // 1.3, before: the unread positions, and the choice of 1 unread chat and 1 channel. The cold page read waits for a
    // settled baseline that also holds the controls; no conversation other than the self-chat is read before it.
    const before = await choose();
    let positions = before.picks;
    if (cold) {
      await settleBaseline(before);
      positions = baseline!.picks;
      noMarkerWrites();
    }
    const chatId = before.chat!;
    const chatBefore = positions[chatId] ?? [];
    if (!chatBefore.length) stop('unread-field');
    // `cold-page-read`: a small page size, so that a conversation with more messages gives a partial answer.
    const pageSize = o.only === 'cold-page-read' ? PAGING_PAGE_SIZE : null;
    const sized = (change: RequestChange): RequestChange =>
      pageSize === null ? change : { ...change, query: { ...change.query, pageSize: String(pageSize) } };
    const chatTrack = { conversation: 'chat', id: chatId, before: chatBefore } as const;
    /** 1.3: the unread position of the chat after each read of it. */
    const chatUnread = async (): Promise<void> => {
      const outcome = await compareUnread();
      report.unread = {
        fields: chatBefore.map((f) => ({ path: safePath(f.path), type: f.type })),
        unchanged: (report.unread?.unchanged ?? true) && outcome === 'unchanged',
      };
      if (outcome === 'changed') stop('unread-position-changed');
      if (outcome === 'noisy') stop('unread-position-noisy');
      noMarkerWrites();
    };

    // 1.2: the first page and the older page of the chat.
    const first = historyRequestChange(observed.url, chatId);
    report.chat = {
      conversationForm: idForm(chatId),
      removedQueryNames: first.removed.map(safeName),
      ...(pageSize === null ? {} : { pageSize }),
    };
    await verified();
    const firstAnswer = await read('chat-first', (o) => sized(historyRequestChange(o.url, chatId).change), chatTrack);
    const firstFacts = pageFacts(firstAnswer.json, chatId, deps.now());
    report.chat.first = {
      status: firstAnswer.status,
      count: firstFacts.count,
      oldestAgeDays: firstFacts.oldestAgeDays,
      paging: pagingFacts(firstAnswer.json),
    };
    report.chat.firstAnswer = summary(firstAnswer);
    if (firstFacts.foreign) stop('chat-first-foreign-conversation');
    await chatUnread();
    const link = olderPageLink(
      firstAnswer.json,
      changedUrl(observed.url, historyRequestChange(observed.url, chatId).change),
    );
    if ('check' in link) {
      // The cold page read never guesses a time-based query: it records the metadata fields and types only.
      if (o.only === 'cold-page-read') {
        const metadata = metadataOf(firstAnswer.json);
        report.chat.olderLink = {
          linkFields: link.linkFields ?? [],
          check: link.check,
          metadataFields: metadata ? fields(metadata.value) : [],
          segmentStartAfterOldest: segmentStartAfterOldest(firstAnswer.json, firstFacts.oldest),
        };
        return stop('older-link');
      }
      report.chat.olderLink = { linkFields: link.linkFields ?? [] };
      return stop(link.check);
    }
    report.chat.olderLink = {
      field: link.field,
      metadata: link.metadata,
      queryNames: link.queryNames,
      path: link.path,
      valueForms: linkValueForms(link.url),
    };
    await verified();
    const olderAnswer = await read('chat-older', (o) => linkRequestChange(o.url, link.url), chatTrack);
    const olderFacts = pageFacts(olderAnswer.json, chatId, deps.now());
    report.chat.older = {
      status: olderAnswer.status,
      count: olderFacts.count,
      oldestAgeDays: olderFacts.oldestAgeDays,
      paging: pagingFacts(olderAnswer.json),
    };
    report.chat.overlap = [...olderFacts.ids].some((id) => firstFacts.ids.has(id));
    if (olderFacts.foreign) stop('chat-older-foreign-conversation');
    await chatUnread();

    // 1.4: the first page of 1 channel, and how a reply names its root post.
    const chatChannel = before.channel;
    if (!chatChannel) {
      report.channel = { found: false };
      return report;
    }
    const channelBefore = positions[chatChannel] ?? [];
    report.channel = { found: true, conversationForm: idForm(chatChannel), status: 0 };
    await verified();
    const channelAnswer = await read('channel', (o) => sized(historyRequestChange(o.url, chatChannel).change), {
      conversation: 'channel',
      id: chatChannel,
      before: channelBefore,
    });
    const channelFacts = pageFacts(channelAnswer.json, chatChannel, deps.now());
    const roots = replyRootForms(channelAnswer.json);
    report.channel = {
      found: true,
      conversationForm: idForm(chatChannel),
      status: channelAnswer.status,
      ...(pageSize === null ? {} : { pageSize }),
      count: channelFacts.count,
      replies: roots.replies,
      replyRoot: roots.fields,
      answer: summary(channelAnswer),
      paging: pagingFacts(channelAnswer.json),
    };
    if (channelFacts.foreign) stop('channel-foreign-conversation');
    const channelOutcome = await compareUnread();
    report.channel.unreadUnchanged = channelOutcome === 'unchanged';
    if (channelOutcome === 'changed') stop('channel-unread-position-changed');
    if (channelOutcome === 'noisy') stop('channel-unread-position-noisy');
    noMarkerWrites();
    await verified();
    return report;
  } catch (error) {
    if (error instanceof DiagnoseStop) report.stoppedAt = error.check;
    else {
      report.stoppedAt = 'error';
      report.errorName = errorClass(error);
      const code = errorCode(error);
      if (code) report.failureReason = code;
    }
    // A read was sent and the stop came before its comparison: compare now. The stop stays the one recorded.
    if (pending.length)
      await compareUnread().catch((failure: unknown) => {
        report.unreadChecksFailed = errorClass(failure);
      });
    return report;
  } finally {
    recordWorkers();
    const arming = await deps.workerArming?.().catch(() => null);
    if (arming) report.workerArming = arming;
  }
}

/** `cold-census-no-chat`: how long the census watches after the member page loaded. */
export const NO_CHAT_SETTLE_MS = 60_000;

/**
 * The census trigger of `cold-census-no-chat`: it loads the Teams member page (`openTeamsMemberPage`: `about:blank`, then
 * Teams, and the wait for the membership answer and the account button) and nothing more. It runs no identity check,
 * because that check opens the account menu; it opens no conversation, clicks nothing, presses no key and sends no
 * request of its own. `close` ends the member page of the last run; a new run closes the one before.
 */
export function watchOnlyTrigger(open: () => Promise<{ close(): Promise<void> }>): {
  run(stage: { name: string }): Promise<void>;
  close(): Promise<void>;
} {
  let member: { close(): Promise<void> } | undefined;
  const close = async (): Promise<void> => {
    const last = member;
    member = undefined;
    await last?.close().catch(() => undefined);
  };
  return {
    async run(stage) {
      await close();
      stage.name = 'member-page';
      member = await open();
      stage.name = 'done';
    },
    close,
  };
}

/**
 * The real run in `session` (the caller owns it): the Outlook principal, then `diagnoseTeamsHistory` on the leased
 * Microsoft page. Writes the report to `reportPath` only when it has no redaction violation. Returns counts only.
 *
 * The observation and the census use the same trigger: a fresh Teams document (`openTeamsMemberPage` loads
 * `about:blank`, then Teams), the member identity, then the self-chat through the people search. The census reloads
 * rather than opening the self-chat again in the same document, so that the client starts from the same state as in
 * the observation.
 *
 * Before the first trigger it arms the worker observer for the Teams origin, so that each dedicated worker of a Teams
 * document starts with the observer, and it starts the census tap as the read-marker watch. Both end with the run.
 */
export async function diagnoseTeamsSession(
  session: BrowserSession,
  signal: AbortSignal,
  reportPath: string,
  o: DiagnoseOptions = {},
): Promise<Record<string, boolean | number>> {
  signal.throwIfAborted();
  const origins = session.origins('microsoft');
  if (!origins.app.teams || origins.app.teams !== TEAMS_ORIGIN) throw new Error('teams-unavailable');
  return session.withAccountPage<Record<string, boolean | number>>(
    { provider: 'microsoft', accountKey: 'identity-check' },
    async (page) => {
      const outlook = await readSignedInIdentity(page, 'microsoft', origins, { compareMicrosoftObject: true });
      if (outlook.kind !== 'signed-in' || !outlook.identity.tenant || !outlook.identity.microsoftObjectId)
        return { outlook_principal: false };
      const { accountKey, label: address, tenant, microsoftObjectId: objectId } = outlook.identity;
      const principal: OutlookPrincipal = { accountKey, address, tenant, objectId };
      const writes: Required<MarkerWrites> = { self: 0, other: 0, sources: {} };
      // The read-marker watch: every request of the page, its workers and the Teams shared and service workers.
      // The address is read here and not kept.
      const { startCensusTap } = await import('./requestCensus');
      const watch: CensusTap = await startCensusTap(page as unknown as CensusPage, TEAMS_ORIGIN, {
        onRequest: ({ method, url, source }) => {
          const kind = markerWriteKind(method, url);
          if (!kind) return;
          writes[kind]++;
          if (kind === 'other') writes.sources[source] = (writes.sources[source] ?? 0) + 1;
        },
      });
      let member: Awaited<ReturnType<typeof openTeamsMemberPage>> | undefined;
      /** The trigger of the observation and of the census. It names each stage in `stage.name` as it starts. */
      const openTeams = async (stage: { name: string }): Promise<void> => {
        await member?.close().catch(() => undefined);
        member = undefined;
        stage.name = 'member-page';
        member = await openTeamsMemberPage(page, principal, signal);
        stage.name = 'identity';
        if (!(await member.identity())) throw new DiagnoseStop('identity-before');
        stage.name = 'self-chat';
        const opened = await openSelfChat(page, principal, { onStage: (step) => (stage.name = `self-chat-${step}`) });
        if (!opened) throw new DiagnoseStop('self-chat-open');
        stage.name = 'done';
      };
      const observeStage = { name: 'not-started' };
      // `cold-page-read` only: the header names of a messages request of a dedicated worker in the window, as evidence
      // for `page-auth-differs`. The page read does not depend on it. It ends with the run.
      const evidence = new AbortController();
      const endEvidence = (): void => evidence.abort();
      signal.addEventListener('abort', endEvidence, { once: true });
      const workerMessages: { names: Promise<string[] | null> | null } = { names: null };
      try {
        await armWorkerObserver(page, { origin: TEAMS_ORIGIN });
        const report = await diagnoseTeamsHistory(
          {
            now: () => Date.now(),
            // The worker that sent the history request, or the page for a client that sends it from the page.
            observe: () =>
              observeWorkerRequest(
                page,
                { ...CHAT_SERVICE_MATCH, timeoutMs: 30_000 },
                () => openTeams(observeStage),
                signal,
                { page: true },
              ),
            call: (observed, change) =>
              observed.context === 'dedicated-worker'
                ? callInWorker(page, observed, change, { signal })
                : callInPage(page, observed, change, { signal }),
            identity: async () => !!member && !!(await member.identity()),
            store: (ids) =>
              page.evaluate(teamsUnreadPositions, {
                tenant,
                objectId,
                ids,
                minMessages: PAGING_PAGE_SIZE,
                now: Date.now(),
              }),
            markerWrites: () => ({ ...writes, sources: { ...writes.sources } }),
            workers: () => workerStats(page),
            workerArming: () => workerArming(page),
            observeWindow: async () => {
              const { pagePatchInPage } = await import('./requestCensus');
              const patch = await page.evaluate(pagePatchInPage).catch(() => null);
              return { triggerStage: observeStage.name, pageCalls: patch?.calls ?? null };
            },
            // The cold steps only: the Teams page is left first, then its client stores are cleared.
            clearStores: async () => {
              await page.goto('about:blank', { waitUntil: 'commit' });
              return clearTeamsClientStores(page, TEAMS_ORIGIN);
            },
            // The cold page read: the page observer, with its retention, is armed in `about:blank`, before the Teams
            // document loads, so that the early properties request stays in the page store.
            observePage: async () => {
              await ensureObserver(page, { retain: PAGE_CHAT_SERVICE_MATCH });
              workerMessages.names = observeWorkerRequest(
                page,
                { ...WORKER_MESSAGES_MATCH, timeoutMs: 180_000 },
                async () => undefined,
                evidence.signal,
              ).then(
                (request) => [...request.headerNames],
                () => null,
              );
              const request = await observeRequest(
                page,
                { ...PAGE_CHAT_SERVICE_MATCH, timeoutMs: 30_000 },
                () => openTeams(observeStage),
                signal,
              );
              return { ...request, context: 'page' as const };
            },
            observedStatus: (request) => observedStatus(page, request),
            workerMessageHeaders: async () => (workerMessages.names ? await workerMessages.names : null),
            census: async () => {
              const { runRequestCensus } = await import('./requestCensus');
              const watchOnly = o.only === 'cold-census-no-chat';
              const loadOnly = watchOnlyTrigger(() => openTeamsMemberPage(page, principal, signal));
              try {
                return await runRequestCensus({
                  // The leased Playwright page; `CensusPage` names only what the census reads of it.
                  page: page as unknown as CensusPage,
                  teamsOrigin: TEAMS_ORIGIN,
                  arm: () => ensureObserver(page),
                  // `cold-census-no-chat`: the member page only, with no identity check, no click and no self-chat.
                  trigger: watchOnly ? loadOnly.run : openTeams,
                  // A cold client syncs for about a minute: the watch-only census watches that long after the load.
                  ...(watchOnly ? { triggerKind: 'reload-no-self-chat' as const, settleMs: NO_CHAT_SETTLE_MS } : {}),
                  signal,
                });
              } finally {
                await loadOnly.close();
              }
            },
          },
          tenant,
          o,
        );
        if (redactionViolations(report).length) throw new Error('teams-diagnose-unredacted');
        writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
        return {
          outlook_principal: true,
          report_written: true,
          stopped: report.stoppedAt !== null,
          history_requests: report.requests.length,
          worker_context: report.observed?.context === 'dedicated-worker',
          workers_started: report.workers?.started ?? 0,
          census_groups: report.census && 'groups' in report.census ? report.census.groups.length : 0,
          census_messages_groups: report.census && 'messages' in report.census ? report.census.messages.length : 0,
          cold_cleared: report.cold?.cleared.length ?? 0,
          page_context: report.observed?.context === 'page',
          store_ready: report.storeWait?.ready ?? false,
          baseline_settled: report.baseline?.settled ?? false,
          drift_measured: report.drift !== undefined,
          // `cold-census-no-chat`: the properties requests of the load (-1: no time).
          properties_page: report.census && 'properties' in report.census ? report.census.properties.page : 0,
          properties_worker:
            report.census && 'properties' in report.census ? report.census.properties.dedicatedWorker : 0,
          properties_seconds:
            report.census && 'properties' in report.census
              ? (report.census.properties.firstPageSecondsAfterLoad ?? -1)
              : -1,
        };
      } finally {
        endEvidence();
        signal.removeEventListener('abort', endEvidence);
        await workerMessages.names?.catch(() => null);
        await watch.stop().catch(() => undefined);
        await disarmWorkerObserver(page).catch(() => undefined);
        await member?.close().catch(() => undefined);
      }
    },
    signal,
  );
}
