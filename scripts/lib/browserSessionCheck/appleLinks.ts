/**
 * The iCloud item-link probe of the real-account check runner: `--source apple-links [--diagnose]` (owner decision
 * 2026-12-08: Brief gets "open in iCloud" links only if a link opens the specific item). For each of the 4 iCloud web
 * apps (Mail, Notes, Contacts, Calendar), in hidden pages of the signed-in profile, it:
 *
 * 1. Reads a sample of items through Brief's own iCloud clients (the ids that Brief stores, and the text that the list
 *    shows: a subject, a note title, a name, an event title).
 * 2. Loads the app and records the shape of the address (`urlShape`: every token that is not a route word is masked).
 * 3. With selection on for the app, clicks 2 items (A, then B) of the list and records whether the address changes and
 *    whether it then holds the item's id (by id kind only).
 * 4. Loads the address of A in a fresh document, and the bare app address as a control, and checks which item the page
 *    shows as selected (A or B).
 * 5. Tries candidate deep links built from an id that Brief's client read (`candidateLinks`), and checks the same way.
 *
 * Mail is never marked read:
 *
 * - Every page has a request guard (`guardRequest`): on the iCloud service hosts only the read calls go out; every other
 *   call that is not a GET is aborted. A Mail `message/get` goes out only with `dontMarkAsRead: true`.
 * - Mail selects only a message whose list flags and whose whole thread are read (\Seen), with a subject that no other
 *   listed message has. Mail selection runs only when `BRIEF_CHECK_LINKS_SELECT` names `mail`.
 * - The unread count of every folder is read before and after each Mail step. A change stops all Mail work.
 *
 * Nothing is typed, sent, moved, flagged, edited, created or deleted. The output holds counts and booleans; `--diagnose`
 * adds masked address shapes and DOM counts on stderr. No subject, name, title, address or id leaves the runner.
 *
 * Options (environment): `BRIEF_CHECK_LINKS_APPS` (default `mail,notes,contacts,calendar`) and
 * `BRIEF_CHECK_LINKS_SELECT` (default `notes,contacts,calendar`).
 */
import type { ElementHandle, Frame, Page } from 'playwright-core';
import type { ProviderOriginSet } from '../../../src/shared/node/browser-session/providerOrigins';
import { systemClock } from '../../../src/shared/node/browser-session/clock';
import { createPacer, PACING, type Pacer } from '../../../src/shared/node/browser-session/pacing';
import { readSignedInIdentities } from '../../../src/main/browser-session/signedInIdentities';
import { createIcloudMailBrowserClient } from '../../../src/connectors/apple-mail/browser/client';
import { createIcloudNotesBrowserClient } from '../../../src/connectors/apple-notes/browser/client';
import { icloudNoteLink } from '../../../src/connectors/apple-notes/browser/connector';
import { createIcloudContactsBrowserClient } from '../../../src/connectors/apple-contacts/browser/client';
import { createIcloudCalendarBrowserClient } from '../../../src/connectors/apple-calendar/browser/client';
import { isPlainName, maskHost, maskPath } from './structure';
import { maskFacts } from './appleProbe';

export type AppleLinkApp = 'mail' | 'notes' | 'contacts' | 'calendar';
export const APPLE_LINK_APPS: readonly AppleLinkApp[] = ['mail', 'notes', 'contacts', 'calendar'];

const DAY_MS = 86_400_000;
/** How long an app may load before the probe reads it. */
const APP_SETTLE_MS = 15_000;
/** How long the page may react to a click. */
const CLICK_SETTLE_MS = 5_000;
/** The most items of each app that the probe looks for in the page. */
const ITEM_LIMIT = 60;

// ---------------------------------------------------------------------------------------------------------------------
// Pure parts: address shapes, id kinds, the request guard and the item text.

/** Route words that an iCloud address can hold and that name no person and no item. Every other token is masked. */
const ROUTE_WORDS = new Set([
  'mail',
  'notes',
  'contacts',
  'calendar',
  'reminders',
  'applications',
  'current',
  'index.html',
  'en-us',
  'en_us',
  'day',
  'week',
  'month',
  'year',
  'agenda',
  'list',
  'event',
  'events',
  'folder',
  'folders',
  'note',
  'contact',
  'card',
  'cards',
  'group',
  'groups',
  'all',
  'message',
  'messages',
  'mailbox',
  'mailboxes',
  'thread',
  'threads',
  'inbox',
  'sent',
  'drafts',
  'archive',
  'junk',
  'trash',
  'search',
  'view',
  'compose',
  'home',
  'edit',
  'detail',
  'details',
  'id',
  'guid',
  'uid',
  'icloud',
]);

/** Ids that Brief's clients read, by value: the kind of each (such as `note_record`). */
export type IdIndex = ReadonlyMap<string, string>;

/** A masked token's class: digits, a UUID, hex, an id-like word, an encoded token or text. */
export function tokenClass(token: string): string {
  if (/^\d+$/.test(token)) return 'n';
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(token)) return 'uuid';
  if (/^[0-9a-f]+$/i.test(token)) return 'hex';
  if (/^[A-Za-z0-9_-]+$/.test(token)) return 'id';
  if (/^[A-Za-z0-9_.~%+=:@-]+$/.test(token)) return 'enc';
  return 'text';
}

const decoded = (token: string): string => {
  try {
    return decodeURIComponent(token);
  } catch {
    return token;
  }
};

/** The kind of an id that the token holds in full (`=kind`) or inside it (`~kind`, ids of 8 characters or more). */
function idMark(token: string, index: IdIndex): string {
  const exact = index.get(token);
  if (exact) return `=${exact}`;
  for (const [value, kind] of index) if (value.length >= 8 && token.includes(value)) return `~${kind}`;
  return '';
}

export interface Base64Token {
  /** The decoded text. */
  text: string;
  urlSafe: boolean;
  padded: boolean;
}

/**
 * A token that is base64 (standard or URL-safe) of printable UTF-8 text, decoded; else null. Seen on the Notes address
 * (run 2, 2026-12-08): `/notes/note/<token of 88 characters>`.
 */
export function base64Token(token: string): Base64Token | null {
  const t = decoded(token);
  if (t.length < 16 || t.length % 4 === 1 || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(t)) return null;
  const text = Buffer.from(t.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  // eslint-disable-next-line no-control-regex -- control characters mark bytes that are not text
  if (text.length < 8 || /[\u0000-\u0008\u000e-\u001f\ufffd]/.test(text)) return null;
  return { text, urlSafe: /[-_]/.test(t), padded: t.endsWith('=') };
}

/** Text as base64 in the same form as `like`. */
export function encodeLike(text: string, like: Base64Token): string {
  let out = Buffer.from(text, 'utf8').toString('base64');
  if (like.urlSafe) out = out.replace(/\+/g, '-').replace(/\//g, '_');
  return like.padded ? out : out.replace(/=+$/, '');
}

/**
 * 1 address token, masked: a route word stays (lower case); anything else is its class, its length and its id kind. A
 * base64 token of text adds `^b64`, the id kind inside the decoded text, and `^json` when the text is JSON.
 */
export function maskToken(token: string, index: IdIndex): string {
  if (token === '') return '';
  const text = decoded(token);
  if (ROUTE_WORDS.has(text.toLowerCase())) return text.toLowerCase();
  const mark = idMark(text, index);
  const b64 = mark ? null : base64Token(token);
  const inner = b64 ? `^b64${/^[[{]/.test(b64.text) ? '^json' : ''}${idMark(b64.text, index)}` : '';
  return `<${tokenClass(text)}${text.length}${mark}${inner}>`;
}

const SEPARATORS = /([/?&=#!:;,|])/;

/** A query or hash text, masked token by token. Separators stay. */
const maskParts = (text: string, index: IdIndex): string =>
  text
    .split(SEPARATORS)
    .map((part, i) => (i % 2 === 1 ? part : maskToken(part, index)))
    .join('');

/**
 * The shape of an address: the host when it belongs to the provider, the path, query and hash with every token masked
 * (`maskToken`). No value of the address leaves this function.
 */
export function urlShape(url: string, index: IdIndex, domains: readonly string[]): string {
  if (url === 'about:blank') return url;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return '<url>';
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return '<url>';
  const host = maskHost(url, domains);
  const path = u.pathname
    .split('/')
    .map((segment) => maskToken(segment, index))
    .join('/');
  const query = [...u.searchParams.entries()]
    .map(([key, value]) => `${isPlainName(key) && key.length <= 24 ? key : '<key>'}=${maskParts(value, index)}`)
    .join('&');
  const hash = u.hash.length > 1 ? `#${maskParts(decoded(u.hash.slice(1)), index)}` : u.hash;
  return `${host}${path}${query ? `?${query}` : ''}${hash}`;
}

/** The masked shape of the decoded text of each base64 token in the address's path. */
export function decodedShapes(url: string, index: IdIndex): string[] {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return [];
  }
  return u.pathname.split('/').flatMap((token) => {
    const b64 = base64Token(token);
    return b64 ? [maskParts(b64.text, index)] : [];
  });
}

/** The tokens of an address's path, query values and hash, decoded. */
function addressTokens(url: string): string[] {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return [];
  }
  const parts = [
    ...u.pathname.split('/'),
    ...[...u.searchParams.values()].flatMap((v) => v.split(SEPARATORS)),
    ...decoded(u.hash.slice(1)).split(SEPARATORS),
  ];
  const tokens = parts.map(decoded).filter((t) => t.length > 0);
  return [...tokens, ...tokens.flatMap((t) => base64Token(t)?.text ?? [])];
}

/** The kinds of the given ids that the address holds: a whole token, or inside a token for ids of 8 characters or more. */
export function idKindsIn(url: string, ids: readonly LinkId[]): string[] {
  const tokens = addressTokens(url);
  const kinds = new Set<string>();
  for (const id of ids)
    if (tokens.some((t) => t === id.value || (id.value.length >= 8 && t.includes(id.value)))) kinds.add(id.kind);
  return [...kinds].sort();
}

export interface GuardDecision {
  allow: boolean;
  service: 'mail' | 'contacts' | 'calendar' | 'notes' | 'setup' | 'shell' | 'other';
}

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const MAIL_READS = new Set([
  '/mailws2/v1/geqs/query',
  '/mailws2/v1/thread/get',
  '/mailws2/v1/thread/search',
  '/mailws2/v1/event/list',
]);
const NOTES_READS = /\/(records\/query|records\/lookup|changes\/zone|changes\/database|zones\/list|zones\/lookup)$/;

/**
 * The request guard of every probe page. On the iCloud domains: the Mail service lets out only its read calls, and a
 * `message/get` only with `dontMarkAsRead: true`; Contacts, Calendar and Notes let out reads only; the session check
 * (`/setup/ws/1/`) goes out; any other call that is not a GET is aborted. Requests to other hosts are not routed.
 */
export function guardRequest(r: { method: string; url: string; postData: string | null }): GuardDecision {
  let u: URL;
  try {
    u = new URL(r.url);
  } catch {
    return { allow: false, service: 'other' };
  }
  const host = u.hostname.toLowerCase();
  const path = u.pathname;
  const method = r.method.toUpperCase();
  const read = READ_METHODS.has(method);
  if (path.startsWith('/mailws2/') || path.startsWith('/wm/') || /(^|[.-])mcc(gateway)?[.-]/.test(host)) {
    if (read) return { allow: !path.includes('/message/download'), service: 'mail' };
    if (method !== 'POST') return { allow: false, service: 'mail' };
    if (MAIL_READS.has(path)) return { allow: true, service: 'mail' };
    if (path === '/mailws2/v1/message/get')
      return { allow: /"dontMarkAsRead"\s*:\s*true/.test(r.postData ?? ''), service: 'mail' };
    return { allow: false, service: 'mail' };
  }
  if (path.startsWith('/co/') || host.includes('contactsws'))
    return { allow: read || (method === 'POST' && path === '/co/changeset'), service: 'contacts' };
  if (path.startsWith('/ca/') || host.includes('calendarws')) return { allow: read, service: 'calendar' };
  if (path.startsWith('/database/') || host.includes('ckdatabasews'))
    return { allow: read || (method === 'POST' && NOTES_READS.test(path)), service: 'notes' };
  if (path.startsWith('/setup/ws/1/')) return { allow: true, service: 'setup' };
  // The shell of icloud.com waits for these 2 calls before it shows an app (run 1, 2026-12-08). Brief's own iCloud
  // page lets them out on every load: the preference sync of the web app and the read of the account's handles.
  if (method === 'POST' && host.includes('keyvalueservice') && path === '/json/sync')
    return { allow: true, service: 'shell' };
  if (method === 'POST' && path.endsWith('/VCProfileService.woa/wa/icloudGetHandles'))
    return { allow: true, service: 'shell' };
  return { allow: read, service: 'other' };
}

/** Text as the page compares it: white space collapsed, lower case. */
export const normalizeText = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase();

export interface LinkId {
  kind: string;
  value: string;
}

export interface LinkItem {
  /** All of these texts (normalized) are in the item's list row. */
  needles: string[];
  /** The ids that Brief's client read for the item. */
  ids: LinkId[];
  /** Selecting the item is safe. For Mail: the message and its whole thread are read. */
  safe: boolean;
}

/**
 * The items whose needles no other item has: an item with no needle of 3 characters or more, or with the same needles
 * as another item, is dropped. The order stays.
 */
export function uniqueItems(items: readonly LinkItem[]): LinkItem[] {
  const keyOf = (item: LinkItem) => item.needles.join('\u0000');
  const counts = new Map<string, number>();
  for (const item of items) counts.set(keyOf(item), (counts.get(keyOf(item)) ?? 0) + 1);
  // An item whose texts are all inside another item's texts could select the other item (a title inside a longer one).
  const covered = (x: LinkItem, y: LinkItem) => x.needles.every((n) => y.needles.some((m) => m.includes(n)));
  return items.filter(
    (item) =>
      item.needles.some((n) => n.length >= 3) &&
      counts.get(keyOf(item)) === 1 &&
      !items.some((other) => other !== item && covered(item, other)),
  );
}

/**
 * The item that a selected row shows: the item whose texts are all in one of the selected rows' texts, the one with
 * the most text when several fit. Null when none fits. The texts stay in the runner's memory and are never printed.
 */
export function selectedItem(texts: readonly string[], items: readonly LinkItem[]): LinkItem | null {
  let best: LinkItem | null = null;
  let size = -1;
  for (const item of items) {
    if (item.needles.length === 0 || !texts.some((t) => item.needles.every((n) => t.includes(n)))) continue;
    const total = item.needles.reduce((n, needle) => n + needle.length, 0);
    if (total > size) [best, size] = [item, total];
  }
  return best;
}

/** The item whose first id (its own id, such as the note record) the address holds. */
export function addressItem(url: string, items: readonly LinkItem[]): LinkItem | null {
  return items.find((item) => item.ids[0] && idKindsIn(url, [item.ids[0]]).length > 0) ?? null;
}

/** The ids of all items, by value, for `urlShape`. Short digit ids (a Mail UID) are left out: they match too much. */
export function indexOf(items: readonly LinkItem[]): Map<string, string> {
  const index = new Map<string, string>();
  for (const item of items)
    for (const id of item.ids) if (id.value.length >= 6 || !/^\d+$/.test(id.value)) index.set(id.value, id.kind);
  return index;
}

/** The first item of each needle set, in order. Items with no needle of 3 characters or more are dropped. */
export function firstOfEach(items: readonly LinkItem[]): LinkItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = item.needles.join('\u0000');
    if (!item.needles.some((n) => n.length >= 3) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Candidate deep links of an item, built from an id that Brief's client read: the address that a selection showed,
 * with the selected item's id replaced by this item's id of the same kind, and fixed guesses for the app.
 */
export function candidateLinks(
  app: AppleLinkApp,
  base: string,
  item: LinkItem,
  observed: { url: string; item: LinkItem } | null,
): Array<{ label: string; url: string }> {
  const out: Array<{ label: string; url: string }> = [];
  const id = (kind: string) => item.ids.find((i) => i.kind === kind)?.value;
  if (observed) {
    for (const from of observed.item.ids) {
      const to = id(from.kind);
      if (!to || from.value.length < 6) continue;
      for (const [a, b] of [
        [from.value, to],
        [encodeURIComponent(from.value), encodeURIComponent(to)],
      ] as const) {
        if (!observed.url.includes(a)) continue;
        out.push({ label: `pattern_${from.kind}`, url: observed.url.split(a).join(b) });
        break;
      }
    }
    // The ids inside a base64 token of the address: the same token with each id of this item (all kinds at once), in
    // the same base64 form.
    for (const token of new URL(observed.url).pathname.split('/')) {
      const b64 = base64Token(token);
      if (!b64) continue;
      let text = b64.text;
      for (const from of observed.item.ids) {
        const to = id(from.kind);
        if (to && from.value.length >= 6) text = text.split(from.value).join(to);
      }
      if (text !== b64.text)
        out.push({ label: 'pattern_b64', url: observed.url.split(token).join(encodeLike(text, b64)) });
    }
  }
  const root = base.replace(/\/+$/, '');
  const guess = (label: string, kind: string, form: (v: string) => string) => {
    const value = id(kind);
    if (value) out.push({ label, url: `${root}/${form(encodeURIComponent(value))}` });
  };
  switch (app) {
    case 'notes':
      guess('path_note_record', 'note_record', (v) => v);
      guess('hash_note_record', 'note_record', (v) => `#${v}`);
      break;
    case 'contacts':
      guess('path_contact_id', 'contact_id', (v) => v);
      guess('hash_contact_id', 'contact_id', (v) => `#${v}`);
      break;
    case 'calendar':
      guess('path_event_guid', 'event_guid', (v) => v);
      guess('hash_event_guid', 'event_guid', (v) => `#${v}`);
      break;
    case 'mail':
      guess('path_mail_identifier', 'mail_identifier', (v) => v);
      guess('hash_mail_identifier', 'mail_identifier', (v) => `#${v}`);
      break;
  }
  const seen = new Set<string>();
  return out.filter((c) => !seen.has(c.url) && seen.add(c.url));
}

// ---------------------------------------------------------------------------------------------------------------------
// In-page code. Passed as strings with the arguments as JSON, so it needs no helper of the compiled script.

const IN_PAGE_HELPERS = `
  const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim().toLowerCase();
  const hasAll = (el, needles) => { const t = norm(el.textContent); return needles.every((n) => t.includes(n)); };
  const deepest = (root, needles) => {
    const out = [];
    const walk = (el) => {
      let inner = false;
      for (const c of Array.from(el.children)) if (hasAll(c, needles)) { inner = true; walk(c); }
      if (!inner) out.push(el);
    };
    if (root && hasAll(root, needles)) walk(root);
    return out;
  };
  const ROW = '[role="row"],[role="option"],[role="listitem"],[role="treeitem"],[role="gridcell"],[role="button"],[role="link"],[role="menuitem"],[role="article"],li,a[href],button,[aria-selected],[draggable="true"],[data-id],[tabindex]';
  const rowsOf = (found) => Array.from(new Set(found.map(rowOf)));
  const rowOf = (el) => { for (let e = el, i = 0; e && i < 8; e = e.parentElement, i++) if (e.matches && e.matches(ROW)) return e; return el; };
  const classOf = (e) => (e.className && typeof e.className === 'object' ? e.className.baseVal : e.className) || '';
  const ariaSelected = (el) => { for (let e = el, i = 0; e && i < 10; e = e.parentElement, i++) { if (e.getAttribute('aria-selected') === 'true' || e.getAttribute('aria-pressed') === 'true' || e.getAttribute('aria-checked') === 'true' || (e.hasAttribute('aria-current') && e.getAttribute('aria-current') !== 'false')) return true; } return false; };
  const classSelected = (el) => { for (let e = el, i = 0; e && i < 10; e = e.parentElement, i++) { if (/(^|[\\s_-])(is-?)?(selected|current)($|[\\s_-])/i.test(classOf(e))) return true; } return false; };
  const inDialog = (el) => !!(el.closest && el.closest('[role="dialog"],[role="alertdialog"],[aria-modal="true"],dialog'));
  // The app's own pane: the shell's header and menus also show text (the account's name, the app names).
  const scope = () => document.querySelector('ui-main-pane') || document.querySelector('main,[role="main"]') || document.body;
`;

/** Runs in a frame: counts of list-like elements, of items found and of attributes that hold a known id. */
function domFactsCode(needleSets: string[][], ids: string[]): string {
  return `((args) => {
    ${IN_PAGE_HELPERS}
    const SELECTORS = ['[role="row"]','[role="option"]','[role="listitem"]','[role="treeitem"]','[role="gridcell"]','[role="listbox"]','[role="grid"]','[role="list"]','[role="tree"]','[role="dialog"]','[aria-selected]','[aria-selected="true"]','[aria-current]','li','a[href]','button','[role="button"]','[tabindex]','[contenteditable="true"]','iframe','[draggable="true"]'];
    const counts = {};
    for (const s of SELECTORS) counts[s.replace(/[^A-Za-z]+/g, '_').replace(/^_|_$/g, '')] = document.querySelectorAll(s).length;
    const all = Array.from(document.getElementsByTagName('*'));
    const custom = new Set();
    let shadowRoots = 0;
    for (const el of all) { if (el.tagName.indexOf('-') >= 0 && custom.size < 40) custom.add(el.tagName.toLowerCase()); if (el.shadowRoot) shadowRoots += 1; }
    const body = norm(scope() ? scope().textContent : '');
    let inText = 0, unique = 0, rowLike = 0, selected = 0;
    for (const needles of args.needleSets) {
      if (!needles.every((n) => body.includes(n))) continue;
      inText += 1;
      const found = deepest(scope(), needles);
      const rows = rowsOf(found);
      if (rows.length === 1) { unique += 1; if (rows[0] !== found[0]) rowLike += 1; }
      if (found.some((el) => ariaSelected(el) || classSelected(el))) selected += 1;
    }
    const idSet = new Set(args.ids);
    const attrHits = {};
    let scanned = 0;
    for (const el of all) {
      if (scanned++ > 30000) break;
      for (const a of Array.from(el.attributes)) {
        if (!a.value || a.value.length < 6) continue;
        const hit = idSet.has(a.value) || a.value.split(/[^A-Za-z0-9_.@-]+/).some((t) => idSet.has(t));
        if (hit) { const k = el.tagName.toLowerCase().replace(/-/g, '_') + '__' + a.name.replace(/-/g, '_'); attrHits[k] = (attrHits[k] || 0) + 1; }
      }
    }
    const plain = (k) => (/^[A-Za-z_$][\\w$.:-]{0,47}$/.test(k) && !/\\d{3,}/.test(k)) ? k : '<key>';
    const describe = (el, depth) => {
      const out = { tag: el.tagName.toLowerCase() };
      const attrs = Array.from(el.attributes, (a) => plain(a.name) + (a.name === 'role' ? '=' + plain(a.value) : '')).sort();
      if (attrs.length > 0) out.attrs = attrs;
      if (el.shadowRoot) out.shadow = true;
      if (depth <= 0 || el.children.length === 0) return out;
      const kids = [];
      let more = 0;
      for (const child of Array.from(el.children)) {
        const shape = describe(child, depth - 1);
        const key = JSON.stringify(shape);
        const last = kids[kids.length - 1];
        if (last && last.key === key) last.repeat += 1;
        else if (kids.length < 10) kids.push({ shape, key, repeat: 1 });
        else more += 1;
      }
      out.children = kids.map((k) => (k.repeat > 1 ? Object.assign({}, k.shape, { repeat: k.repeat }) : k.shape));
      if (more > 0) out.more = more;
      return out;
    };
    const root = scope();
    return { elements: all.length, shadowRoots, customTags: Array.from(custom).sort(), counts, itemsInText: inText, itemsUnique: unique, itemsRowLike: rowLike, itemsSelected: selected, attrHits, scope: root ? root.tagName.toLowerCase() : null, scopeElements: root ? root.getElementsByTagName('*').length : 0, scopeTextLength: root ? norm(root.textContent).length : 0, structure: root ? describe(root, 14) : null };
  })(${JSON.stringify({ needleSets, ids })})`;
}

/** Runs in a frame: the indexes of the needle sets whose texts are all in the page's text. */
function presentCode(needleSets: string[][]): string {
  return `((sets) => {
    ${IN_PAGE_HELPERS}
    const body = norm(scope() ? scope().textContent : '');
    const out = [];
    sets.forEach((needles, i) => { if (needles.length > 0 && needles.every((n) => body.includes(n))) out.push(i); });
    return out;
  })(${JSON.stringify(needleSets)})`;
}

/** Runs in a frame: the texts of the rows that the page marks selected (`aria-selected`) and of open dialogs. */
const SELECTED_TEXTS = `(() => {
  ${IN_PAGE_HELPERS}
  const root = scope();
  if (!root) return [];
  return Array.from(root.querySelectorAll('[aria-selected="true"],[role="dialog"],[aria-modal="true"]'))
    .slice(0, 12)
    .map((el) => norm(el.textContent).slice(0, 4000));
})()`;

/**
 * Runs in a frame: the route strings of the app's own code. It reads the scripts that the frame loaded (static files of
 * the web app) and keeps the quoted strings that start with an app path or that a router names as a `path`.
 */
const ROUTE_STRINGS = String.raw`(async () => {
  const found = new Set();
  const srcs = Array.from(document.scripts).map((s) => s.src).filter(Boolean).slice(0, 25);
  const patterns = [
    /["'\x60](\/(?:mail|notes|contacts|calendar)\/[A-Za-z0-9_:\/.*?-]{0,60})["'\x60]/g,
    /\bpath\s*:\s*["'\x60]([A-Za-z0-9_:\/.*?-]{1,60})["'\x60]/g,
  ];
  for (const src of srcs) {
    let text = '';
    try { text = await (await fetch(src)).text(); } catch (e) { continue; }
    for (const re of patterns) { re.lastIndex = 0; let m; while ((m = re.exec(text)) && found.size < 80) found.add(m[1]); }
  }
  return { scripts: srcs.length, routes: Array.from(found).sort() };
})()`;

/** Runs in a frame: where the item's text is, and whether the page shows it as selected or in a dialog. */
function locateCode(needles: string[]): string {
  return `((needles) => {
    ${IN_PAGE_HELPERS}
    const found = deepest(scope(), needles);
    return { matches: found.length, rows: rowsOf(found).length, aria: found.some(ariaSelected), cls: found.some(classSelected), dialog: found.some(inDialog) };
  })(${JSON.stringify(needles)})`;
}

/** Runs in a frame: the 1 row that holds the item's text, or null when there is none or more than 1. */
function targetCode(needles: string[]): string {
  return `((needles) => {
    ${IN_PAGE_HELPERS}
    const found = deepest(scope(), needles);
    const rows = rowsOf(found);
    return rows.length === 1 ? rows[0] : null;
  })(${JSON.stringify(needles)})`;
}

// ---------------------------------------------------------------------------------------------------------------------
// The probe.

export interface AppleLinksOptions {
  origins: ProviderOriginSet;
  domains: readonly string[];
  signal: AbortSignal;
  /** Runs `run` with the page of `key` (1 lease for each key). */
  withPage<T>(key: string, run: (page: Page) => Promise<T>): Promise<T>;
  diagnose: boolean;
  diagnostic: (line: string) => void;
  apps?: readonly AppleLinkApp[];
  select?: readonly AppleLinkApp[];
  settleMs?: number;
  clickSettleMs?: number;
  now?: () => number;
}

type Counts = Record<string, number | boolean>;

interface Located {
  matches: number;
  /** The distinct rows (list entries) that hold the matches. */
  rows: number;
  aria: boolean;
  cls: boolean;
  dialog: boolean;
}

const appFrames = (page: Page, domains: readonly string[]): Frame[] =>
  page.frames().filter((f) => f === page.mainFrame() || maskHost(f.url(), domains) !== '<host>');

async function locate(page: Page, domains: readonly string[], needles: string[]): Promise<Located> {
  const out: Located = { matches: 0, rows: 0, aria: false, cls: false, dialog: false };
  for (const frame of appFrames(page, domains)) {
    const r = (await frame.evaluate(locateCode(needles)).catch(() => null)) as Located | null;
    if (!r) continue;
    out.matches += r.matches;
    out.rows += r.rows;
    out.aria ||= r.aria;
    out.cls ||= r.cls;
    out.dialog ||= r.dialog;
  }
  return out;
}

async function selectedTexts(page: Page, domains: readonly string[]): Promise<string[]> {
  const texts: string[] = [];
  for (const frame of appFrames(page, domains))
    texts.push(...(((await frame.evaluate(SELECTED_TEXTS).catch(() => [])) as string[]) ?? []));
  return texts;
}

/** Route strings of static app code only: a path of route words, `:params` and `*`. Anything else is dropped. */
export function routeString(value: string): string | null {
  return /^[A-Za-z0-9_:/.*?-]{1,60}$/.test(value) ? value : null;
}

async function target(page: Page, domains: readonly string[], needles: string[]): Promise<ElementHandle | null> {
  let found: ElementHandle | null = null;
  let total = 0;
  for (const frame of appFrames(page, domains)) {
    const handle = await frame.evaluateHandle(targetCode(needles)).catch(() => null);
    const element = handle?.asElement() ?? null;
    const located = (await frame.evaluate(locateCode(needles)).catch(() => null)) as Located | null;
    total += located?.rows ?? 0;
    if (element && !found) found = element;
  }
  return total === 1 ? found : null;
}

/**
 * Selected as the page tells assistive technology (`aria-selected`, `aria-current`, `aria-pressed`) or open in a dialog.
 * A selected class name is recorded apart: in Notes a container's class marked 9 of 10 items (run 2, 2026-12-08).
 */
const selectedOf = (l: Located): boolean => l.aria || l.dialog;

/** Runs the probe and returns its counts. Numbers and booleans only. */
export async function probeAppleLinks(o: AppleLinksOptions): Promise<Counts> {
  const counts: Counts = {};
  const now = o.now ?? (() => Date.now());
  const apps = o.apps ?? APPLE_LINK_APPS;
  const select = new Set(o.select ?? ['notes', 'contacts', 'calendar']);
  const settleMs = o.settleMs ?? APP_SETTLE_MS;
  const clickSettleMs = o.clickSettleMs ?? CLICK_SETTLE_MS;
  const icloud = o.origins.app.icloud ?? 'https://www.icloud.com';
  const pacer: Pacer = createPacer({ ...PACING.apple, clock: systemClock });
  const diag = (facts: Record<string, unknown>) => {
    if (o.diagnose) o.diagnostic(`diagnose ${JSON.stringify({ source: 'apple-links', ...facts })}`);
  };
  /** The blocked calls, by page, service, method and masked path, with their counts. */
  const blocked = new Map<string, number>();
  const guarded = new WeakSet<Page>();
  const guard = async (page: Page, app: string): Promise<void> => {
    if (guarded.has(page)) return;
    guarded.add(page);
    await page.setViewportSize({ width: 1440, height: 900 }).catch(() => undefined);
    await page.route(
      (url) => maskHost(url.href, o.domains) !== '<host>',
      async (route) => {
        const request = route.request();
        const decision = guardRequest({ method: request.method(), url: request.url(), postData: request.postData() });
        const key = `${app}_requests_${decision.service}_${decision.allow ? 'allowed' : 'blocked'}`;
        counts[key] = ((counts[key] as number | undefined) ?? 0) + 1;
        if (decision.allow) return route.continue().catch(() => undefined);
        const what = `${app} ${decision.service} ${request.method()} ${maskPath(new URL(request.url()).pathname)}`;
        if (blocked.has(what) || blocked.size < 80) blocked.set(what, (blocked.get(what) ?? 0) + 1);
        return route.abort('blockedbyclient').catch(() => undefined);
      },
    );
  };

  await o.withPage('apple-links-data', async (data) => {
    await guard(data, 'data');
    // The identity read can miss a slow first load (run 3, 2026-12-08): 1 more try with a longer wait.
    let account: string | undefined;
    for (const timeoutMs of [30_000, 60_000]) {
      const identities = await readSignedInIdentities(data, 'apple', o.origins, { max: 1, timeoutMs }).catch(() => []);
      account = identities[0]?.accountKey;
      if (account) break;
    }
    counts.signed_in = !!account;
    if (!account) return;
    const clientOptions = { origins: o.origins, pacer, signal: o.signal, account };

    for (const app of apps) {
      const p = (key: string) => `${app}_${key}`;
      try {
        // 1. The items as Brief's client reads them.
        let items: LinkItem[] = [];
        let unread: (() => Promise<number>) | null = null;
        if (app === 'mail') {
          const mail = createIcloudMailBrowserClient(data, clientOptions);
          unread = async () => (await mail.mailboxes()).reduce((n, b) => n + b.unseenCount, 0);
          const boxes = await mail.mailboxes();
          counts[p('unread_before')] = boxes.reduce((n, b) => n + b.unseenCount, 0);
          const inbox = boxes.find((b) => b.name.toLowerCase() === 'inbox');
          if (!inbox) throw new Error('no-inbox');
          const listed = await mail.list(inbox, { since: now() - 90 * DAY_MS, before: null, limit: 40 });
          counts[p('top_listed_unread')] = listed.length > 0 && (listed[0]!.flags & 32) === 0;
          const read: LinkItem[] = [];
          for (const item of listed.slice(0, 30)) {
            const metas = (await mail.thread(inbox.name, item.threadId)).messages;
            const meta = metas.find((m) => m.uid === item.uid);
            const seen = (flags: string[]) => flags.some((f) => /^\\?seen$/i.test(f));
            const safe = (item.flags & 32) !== 0 && metas.length > 0 && metas.every((m) => seen(m.flags));
            read.push({
              needles: meta?.subject ? [normalizeText(meta.subject)] : [],
              ids: [
                { kind: 'mail_identifier', value: item.identifier },
                { kind: 'mail_thread', value: item.threadId },
                { kind: 'mail_uid', value: String(item.uid) },
                ...(meta?.messageId ? [{ kind: 'mail_rfc_id', value: meta.messageId.replace(/^<|>$/g, '') }] : []),
              ],
              safe,
            });
          }
          // A subject that is a part of another listed subject could select the other message.
          items = uniqueItems(read).filter(
            (item) =>
              !read.some((other) => other !== item && other.needles.some((n) => n.includes(item.needles[0] ?? ''))),
          );
          counts[p('items_read_safe')] = items.filter((i) => i.safe).length;
        } else if (app === 'notes') {
          const notes = createIcloudNotesBrowserClient(data, clientOptions);
          const held = new Map<string, { title: string; folder: string | null; at: number }>();
          let token: string | null = null;
          for (let pages = 0; pages < 80; pages++) {
            const page = await notes.changes(token);
            if ('expired' in page) break;
            for (const change of page.changes)
              if (change.kind === 'note' && !change.deleted && !change.locked && change.title)
                held.set(change.key, { title: change.title, folder: change.folderKey, at: change.modifiedAt ?? 0 });
              else if (change.kind === 'removed' || change.kind === 'note') held.delete(change.key);
            token = page.syncToken;
            if (!page.moreComing) break;
          }
          items = uniqueItems(
            [...held.entries()]
              .sort((a, b) => b[1].at - a[1].at)
              .map(([key, note]) => ({
                needles: [normalizeText(note.title)],
                ids: [
                  { kind: 'note_record', value: key },
                  ...(note.folder ? [{ kind: 'note_folder', value: note.folder }] : []),
                ],
                safe: true,
              })),
          );
        } else if (app === 'contacts') {
          const contacts = createIcloudContactsBrowserClient(data, clientOptions);
          const read = await contacts.cards();
          items = uniqueItems(
            read.cards.map((c) => {
              const names = [c.givenName, c.familyName].map(normalizeText).filter((n) => n.length > 0);
              return {
                needles: names.length > 0 ? names : [normalizeText(c.organizationName)].filter((n) => n.length > 0),
                ids: [{ kind: 'contact_id', value: c.identifier }],
                safe: true,
              };
            }),
          );
        } else {
          const calendar = createIcloudCalendarBrowserClient(data, clientOptions);
          const calendars = await calendar.calendars();
          const { events } = await calendar.eventsInRange(
            now() - 7 * DAY_MS,
            now() + 21 * DAY_MS,
            calendars.map((c) => c.identifier),
          );
          // The occurrences of 1 series share a title: keep the first of each title (`firstOfEach`).
          counts[p('occurrences')] = events.length;
          items = firstOfEach(
            events.map((e) => ({
              needles: [normalizeText(e.title)].filter((n) => n.length > 0),
              ids: [
                { kind: 'event_guid', value: e.eventIdentifier },
                { kind: 'event_series', value: e.externalId },
                { kind: 'calendar_id', value: e.calendarIdentifier },
              ],
              safe: true,
            })),
          );
        }
        counts[p('items')] = items.length;
        const index = indexOf(items);
        const shape = (url: string) => urlShape(url, index, o.domains);
        let mailStopped = false;
        /** Mail: the unread count now must equal the count before; else all Mail work stops. */
        const unreadSame = async (step: string): Promise<boolean> => {
          if (!unread) return true;
          const n = await unread();
          counts[p(`unread_after_${step}`)] = n;
          if (n !== counts[p('unread_before')]) {
            mailStopped = true;
            counts[p('stopped_unread_changed')] = true;
          }
          return !mailStopped;
        };

        // 2. The app, loaded in its own page.
        const base = `${icloud}/${app}/`;
        let sample: LinkItem[] = [];
        const facts = async (page: Page) =>
          Promise.all(
            appFrames(page, o.domains).map(async (frame) => ({
              main: frame === page.mainFrame(),
              url: shape(frame.url()),
              // Masked again on this side: plain names, numbers and booleans only.
              dom: maskFacts(
                await frame
                  .evaluate(
                    domFactsCode(
                      sample.map((i) => i.needles),
                      [...index.keys()],
                    ),
                  )
                  .catch(() => null),
                40,
              ),
            })),
          );
        type Probe = { url: string; item: LinkItem };
        let observed: Probe | null = null;
        let otherFolder: Probe | null = null;
        let chosen: LinkItem[] = [];
        await o.withPage(`apple-links-${app}`, async (page) => {
          await guard(page, app);
          await page.goto(base, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
          await page.waitForTimeout(app === 'calendar' ? settleMs * 2 : settleMs).catch(() => undefined);
          counts[p('loaded_on_app_path')] = shape(page.url()).startsWith(`www.icloud.com/${app}`);
          counts[p('frames')] = appFrames(page, o.domains).length;
          // The items whose texts the page holds now (a list shows only some of them).
          const present = new Set<number>();
          for (const frame of appFrames(page, o.domains)) {
            const found = (await frame.evaluate(presentCode(items.map((i) => i.needles))).catch(() => [])) as number[];
            for (const i of found) present.add(i);
          }
          counts[p('items_in_page_text')] = present.size;
          sample = items.filter((_, i) => present.has(i)).slice(0, ITEM_LIMIT);
          diag({ app, step: 'load', top: shape(page.url()), frames: await facts(page) });
          const routes = new Set<string>();
          let scripts = 0;
          for (const frame of appFrames(page, o.domains)) {
            const r = (await frame.evaluate(ROUTE_STRINGS).catch(() => null)) as {
              scripts: number;
              routes: string[];
            } | null;
            scripts += r?.scripts ?? 0;
            for (const route of r?.routes ?? []) if (routeString(route)) routes.add(route);
          }
          counts[p('app_scripts_scanned')] = scripts;
          counts[p('app_route_strings')] = routes.size;
          diag({ app, step: 'routes', routes: [...routes].sort() });
          if (!(await unreadSame('load'))) return;

          // Which sampled items the page shows once, and which it shows as selected already.
          const found: Array<{ item: LinkItem; at: Located }> = [];
          for (const item of sample) found.push({ item, at: await locate(page, o.domains, item.needles) });
          counts[p('items_found_once')] = found.filter((f) => f.at.rows === 1).length;
          counts[p('items_selected_at_load')] = found.filter((f) => selectedOf(f.at)).length;
          chosen = found
            .filter((f) => f.at.rows === 1 && !selectedOf(f.at) && f.item.safe)
            .map((f) => f.item)
            .slice(0, 3);
          counts[p('items_selectable')] = chosen.length;
          if (!select.has(app) || mailStopped) return;
          if (app === 'mail' && (counts['data_requests_mail_allowed'] ?? 0) === 0) {
            counts[p('guard_not_proven')] = true;
            return;
          }

          // 3. Click A, then B, and record the address after each.
          const before = page.url();
          for (const [n, item] of chosen.slice(0, 2).entries()) {
            const label = n === 0 ? 'a' : 'b';
            if (app === 'mail' && !item.safe) break;
            const handle = await target(page, o.domains, item.needles);
            if (!handle) {
              counts[p(`${label}_not_clickable`)] = true;
              continue;
            }
            const was = page.url();
            await handle.click({ timeout: 5_000 }).catch(() => (counts[p(`${label}_click_failed`)] = true));
            await page.waitForTimeout(clickSettleMs).catch(() => undefined);
            const url = page.url();
            counts[p(`${label}_clicked`)] = true;
            counts[p(`${label}_url_changed`)] = url !== was;
            counts[p(`${label}_url_has_item_id`)] = idKindsIn(url, item.ids).length > 0;
            for (const kind of idKindsIn(url, item.ids)) counts[p(`${label}_url_holds_${kind}`)] = true;
            const frameIds = appFrames(page, o.domains)
              .filter((f) => f !== page.mainFrame())
              .flatMap((f) => idKindsIn(f.url(), item.ids));
            counts[p(`${label}_frame_url_has_item_id`)] = frameIds.length > 0;
            const at = await locate(page, o.domains, item.needles);
            counts[p(`${label}_selected_after_click`)] = selectedOf(at);
            const picked = selectedItem(await selectedTexts(page, o.domains), items);
            const named = addressItem(url, items);
            counts[p(`${label}_selected_is_item`)] = picked === item;
            counts[p(`${label}_url_names_an_item`)] = named !== null;
            counts[p(`${label}_url_names_selected_item`)] = named !== null && named === picked;
            counts[p(`${label}_matches_after_click`)] = at.matches;
            diag({
              app,
              step: `select_${label}`,
              decoded: decodedShapes(url, index),
              top: shape(url),
              frames: appFrames(page, o.domains).map((f) => shape(f.url())),
            });
            if (label === 'a' && url !== was) observed = { url, item: named ?? item };
            if (!(await unreadSame(`select_${label}`))) return;
          }
          counts[p('url_changed_on_select')] = page.url() !== before;

          // Notes: open another folder, select its first note, go back to the first folder. The address of that note
          // is then loaded fresh below (`fresh_other_folder`): a link to a note outside the folder that the app opens.
          if (app === 'notes') {
            const folders = async () => {
              const out: ElementHandle[] = [];
              for (const frame of appFrames(page, o.domains))
                out.push(...(await frame.$$('[role="treeitem"]').catch(() => [])));
              return out;
            };
            const selectedIndex = async (handles: ElementHandle[]) => {
              for (const [i, h] of handles.entries())
                if ((await h.getAttribute('aria-selected').catch(() => null)) === 'true') return i;
              return -1;
            };
            let tree = await folders();
            const home = await selectedIndex(tree);
            counts[p('folders')] = tree.length;
            const other = tree.findIndex((_, i) => i !== home && i > 0);
            if (home >= 0 && other >= 0) {
              await tree[other]!.click({ timeout: 5_000 }).catch(() => undefined);
              await page.waitForTimeout(clickSettleMs).catch(() => undefined);
              const was = page.url();
              let first: ElementHandle | null = null;
              for (const frame of appFrames(page, o.domains)) {
                if (first) break;
                first = await frame
                  .$('[aria-selected]:not([role="treeitem"]):not([aria-selected="true"])')
                  .catch(() => null);
              }
              if (first) {
                await first.click({ timeout: 5_000 }).catch(() => undefined);
                await page.waitForTimeout(clickSettleMs).catch(() => undefined);
              }
              const url = page.url();
              const named = addressItem(url, items);
              counts[p('other_folder_url_changed')] = url !== was;
              counts[p('other_folder_url_names_an_item')] = named !== null;
              const folder = (item: LinkItem | null | undefined) =>
                item?.ids.find((i) => i.kind === 'note_folder')?.value;
              counts[p('other_folder_note_in_other_folder')] =
                !!named && !!observed && folder(named) !== folder((observed as Probe).item);
              tree = await folders();
              await tree[home]?.click({ timeout: 5_000 }).catch(() => undefined);
              await page.waitForTimeout(clickSettleMs).catch(() => undefined);
              counts[p('other_folder_back_home')] = (await selectedIndex(await folders())) === home;
              if (named) otherFolder = { url, item: named };
            }
          }
        });

        // 4. Fresh loads: the address of A, and the bare app address as the control.
        const [a, b] = chosen;
        const finalUrls = new Map<string, string>();
        const fresh = async (label: string, url: string, want: LinkItem, other: LinkItem | undefined) =>
          o.withPage(`apple-links-${app}-fresh`, async (page) => {
            await guard(page, app);
            await page.goto('about:blank').catch(() => undefined);
            await page.goto(url, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
            await page.waitForTimeout(settleMs).catch(() => undefined);
            const at = await locate(page, o.domains, want.needles);
            counts[p(`${label}_item_selected`)] = selectedOf(at);
            counts[p(`${label}_item_in_dialog`)] = at.dialog;
            counts[p(`${label}_item_matches`)] = at.matches;
            counts[p(`${label}_item_rows`)] = at.rows;
            counts[p(`${label}_item_class_selected`)] = at.cls;
            counts[p(`${label}_url_has_item_id`)] = idKindsIn(page.url(), want.ids).length > 0;
            const picked = selectedItem(await selectedTexts(page, o.domains), items);
            counts[p(`${label}_selected_is_item`)] = picked === want;
            counts[p(`${label}_selected_any`)] = picked !== null;
            const named = addressItem(page.url(), items);
            counts[p(`${label}_url_names_selected_item`)] = named !== null && named === picked;
            if (other) counts[p(`${label}_other_selected`)] = selectedOf(await locate(page, o.domains, other.needles));
            counts[p(`${label}_url_kept`)] = page.url() === url;
            diag({ app, step: label, top: shape(page.url()), decoded: decodedShapes(page.url(), index) });
            finalUrls.set(label, page.url());
            await page.goto('about:blank').catch(() => undefined);
            return unreadSame(label);
          });
        const seen = observed as Probe | null;
        if (seen && a && !mailStopped) {
          const freshOk = await fresh('fresh_a', seen.url, seen.item, b);
          if (freshOk && b) await fresh('control', base, a, b);
        }

        // 5. Candidate deep links, from an id that Brief's client read.
        // C: an item that the list showed and that was not selected; a plain load is its control.
        // Notes: the newest other note of the folder of the selected note, so that the list holds it (run 6: a title
        // can also be in another note's snippet, so the list text alone does not prove where a note is).
        const folderOf = (item: LinkItem | undefined) => item?.ids.find((i) => i.kind === 'note_folder')?.value;
        const sameFolder =
          app === 'notes' && seen
            ? items.find((i) => i !== seen.item && i !== a && folderOf(i) && folderOf(i) === folderOf(seen.item))
            : undefined;
        const c = sameFolder ?? chosen[2] ?? a ?? (app === 'mail' ? undefined : items[0]);
        if (c && !mailStopped && (app !== 'mail' || (select.has('mail') && c.safe))) {
          if (await fresh('control_c', base, c, b))
            for (const candidate of candidateLinks(app, base, c, seen).slice(0, 3)) {
              const label = `candidate_${candidate.label}`;
              if (!(await fresh(label, candidate.url, c, a))) break;
            }
        }
        // Notes: the parts of the note token, compared between notes (booleans only), and the same link for a note of
        // another folder.
        if (app === 'notes' && seen) {
          const partsOf = (url: string | undefined): string[] => {
            const token = url ? (new URL(url).pathname.split('/').pop() ?? '') : '';
            return base64Token(token)?.text.split('::') ?? [];
          };
          const mine = partsOf(seen.url);
          const control = partsOf(finalUrls.get('control_c'));
          counts[p('token_parts')] = mine.length;
          counts[p('token_last_part_is_note_record')] = mine[mine.length - 1] === seen.item.ids[0]?.value;
          for (const i of [0, 1, 2]) {
            counts[p(`token_part${i}_same_for_other_note`)] = control.length > 0 && mine[i] === control[i];
            counts[p(`token_part${i}_is_note_folder`)] = mine[i] === folderOf(seen.item);
          }
          counts[p('token_part1_is_zone_notes')] = mine[1] === 'Notes';
          // Known CloudKit words, compared only: the database scope and the default owner and zone names.
          for (const [name, word] of [
            ['private', 'private'],
            ['default_owner', '_defaultOwner'],
            ['default_owner_2', '__defaultOwner__'],
            ['default_zone', '_defaultZone'],
          ] as const)
            for (const i of [0, 2]) counts[p(`token_part${i}_is_${name}`)] = mine[i] === word;
          // Runs 10 and 11: part 0 is `Private` and part 2 is `currentUser`, the same for every note.
          counts[p('token_part0_is_capital_private')] = mine[0] === 'Private';
          counts[p('token_part2_is_current_user')] = mine[2] === 'currentUser';
          // The link that Brief builds from the record name alone (`icloudNoteLink`), for the note of the same folder,
          // and the same link with a percent-encoded token (run 12: the app does not take it).
          const raw = new URL(seen.url).pathname.split('/').pop() ?? '';
          counts[p('token_has_percent')] = raw.includes('%');
          counts[p('token_ends_equals')] = /(=|%3D)$/i.test(raw);
          const record = c?.ids.find((i) => i.kind === 'note_record')?.value;
          if (c && record) {
            const built = icloudNoteLink(record);
            counts[p('constant_link_is_pattern_link')] =
              built === candidateLinks(app, base, c, seen).find((l) => l.label === 'pattern_b64')?.url;
            await fresh('candidate_constant', built, c, a);
            const tail = built.slice(built.lastIndexOf('/') + 1);
            await fresh('candidate_constant_encoded', built.replace(tail, encodeURIComponent(tail)), c, a);
          }
          const hop = otherFolder as Probe | null;
          if (hop) await fresh('fresh_other_folder', hop.url, hop.item, seen.item);
          const elsewhere = items.find((i) => folderOf(i) && folderOf(i) !== folderOf(seen.item));
          const link = elsewhere && candidateLinks(app, base, elsewhere, seen).find((l) => l.label === 'pattern_b64');
          counts[p('other_folder_note_found')] = !!elsewhere;
          if (elsewhere && link) await fresh('candidate_other_folder', link.url, elsewhere, seen.item);
        }
        if (app === 'mail') {
          counts[p('unread_after')] = unread ? await unread() : 0;
          counts[p('unread_unchanged')] = counts[p('unread_after')] === counts[p('unread_before')];
        }
      } catch (error) {
        counts[p('error')] = true;
        diag({ app, step: 'error', error: error instanceof Error ? error.name : 'Error' });
      }
    }
  });
  counts.requests_blocked = [...blocked.values()].reduce((n, v) => n + v, 0);
  diag({ step: 'blocked', blocked: Object.fromEntries(blocked) });
  return counts;
}
