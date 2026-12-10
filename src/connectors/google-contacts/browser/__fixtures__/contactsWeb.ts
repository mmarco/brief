/**
 * The fixture Google Contacts web app (add-browser-session-sources D10, task 6.2), on the fixture page server's
 * `contacts.google.localhost` host. The frame (account selection, app page) is `createGoogleAppFixture`. The page and
 * the list call have the real app's form, as seen on 2026-12-06 (`../person.ts`):
 *
 * - The app page holds the labels in its initial data (`AF_initDataCallback`, `[id, name, count, system flag]`) and
 *   calls `POST /u/<n>/_/ContactsUi/data/batchexecute?rpcids=YQqBqc` with a form body: `f.req` holds
 *   `[[["YQqBqc", "[page token, …]", null, "generic"]]]`, and `at` is the page's session token.
 * - The answer is `)]}'` and length-prefixed lines; the `wrb.fr` row holds `[persons, null, next page token?]` with
 *   each person as a JSPB array. The app gives no sync token and no tombstone: a removed card is just absent.
 *
 * The cards are given in the People API's person form and encoded here as the real app encodes them. No call changes
 * a card.
 *
 * The fault hooks of the item resilience suite (make-source-imports-resilient 6.1): a person whose id has another form
 * or no id (`setPersonFault`), a label with an empty name (`setGroups`), a list page that answers 503 for ever
 * (`setPageFault`), a list of another form from a page on (`setMalformed`), and the heal switch (`heal`).
 */
import type { FixtureReply } from '../../../../shared/node/browser-session/testing/fixturePageServer';
import {
  createGoogleAppFixture,
  fixtureJson,
  type GoogleAppFixture,
  type GoogleFixtureAccount,
} from '../../../../shared/node/browser-session/testing/googleAppFixture';
export interface ContactsWebPerson {
  resourceName: string;
  [field: string]: unknown;
}

export type ContactsWebMalformed = 'people' | 'groups' | null;

/**
 * A fault of 1 person in the list answer (make-source-imports-resilient 6.1). `id-form`: the person's id has another
 * form (`x<number>` in place of `c<number>`). `no-id`: the person entry has no id at all.
 */
export type ContactsWebPersonFault = 'id-form' | 'no-id';

export interface ContactsWebFixture extends GoogleAppFixture {
  /** Adds or changes a saved card of `account`. */
  put(account: string, person: ContactsWebPerson): void;
  /** Removes a saved card of `account`: a later full read does not list it. The app gives no tombstone. */
  remove(account: string, resourceName: string): void;
  /** The labels of `account`. A label with an empty name (`name: ''`) is 1 label fault of the suite. */
  setGroups(account: string, groups: readonly unknown[]): void;
  /** The list or the labels answer in another form; for `people`, from the list page `fromPage` (0 first) on. */
  setMalformed(kind: ContactsWebMalformed, o?: { fromPage?: number }): void;
  setPageSize(size: number): void;
  /** Gives the person `resourceName` a fault in every list answer, or removes its fault (null). */
  setPersonFault(resourceName: string, fault: ContactsWebPersonFault | null): void;
  /** The list page `page` (0 first) answers 503 at every read, or no page does (null). */
  setPageFault(page: number | null): void;
  /** Removes every person fault and the page fault: the app gives each person in its normal form again. */
  heal(): void;
}

interface Book {
  cards: Map<string, ContactsWebPerson>;
  groups: readonly unknown[];
}

const RPC = 'YQqBqc';
const PAGE = /^fixture-page:(\d{1,6})$/;

/** The default cards of an account: 2 saved contacts that name the account. */
function defaultCards(account: string): ContactsWebPerson[] {
  const local = account.split('@')[0] ?? 'user';
  return [
    {
      resourceName: 'people/c1001',
      names: [{ displayName: `Ana Contact of ${local}`, givenName: 'Ana' }],
      emailAddresses: [{ value: `ana.${local}@example.org` }],
      metadata: { sources: [{ type: 'CONTACT' }] },
    },
    {
      resourceName: 'people/c1002',
      names: [{ displayName: `Ben Contact of ${local}`, givenName: 'Ben' }],
      phoneNumbers: [{ value: '+1 415 555 0100' }],
      metadata: { sources: [{ type: 'CONTACT' }] },
    },
  ];
}

type Obj = Record<string, unknown>;
const list = (value: unknown): Obj[] => (Array.isArray(value) ? (value as Obj[]) : []);

/** A JSPB field entry: the field metadata first (primary, contact source), then the values at their positions. */
function entry(value: Obj, positions: Readonly<Record<string, number>>, size: number, id: string): unknown[] {
  const out: unknown[] = new Array(size).fill(null);
  const meta: unknown[] = new Array(15).fill(null);
  meta[0] = (value.metadata as Obj | undefined)?.primary === true;
  meta[1] = 1;
  meta[8] = id;
  out[0] = meta;
  for (const [name, at] of Object.entries(positions)) if (typeof value[name] === 'string') out[at] = value[name];
  return out;
}

/** A person of the People API form as the real app's list answer holds it. */
export function personToApp(person: ContactsWebPerson): unknown[] {
  const id = person.resourceName.replace(/^people\//, '');
  const hex = BigInt(id.replace(/^c/, '') || '0').toString(16);
  const meta: unknown[] = new Array(25).fill(null);
  meta[8] = list(person.memberships).map(
    (m) => (m.contactGroupMembership as Obj | undefined)?.contactGroupId ?? 'myContacts',
  );
  meta[15] = '1700000000000';
  meta[21] = [null, null, [[1, hex, null, 1_700_000_000_000_000, '#fixture', 2]]];
  meta[24] = 2;
  const names = list(person.names).map((n) =>
    entry(n, { displayName: 1, givenName: 3, familyName: 4, displayNameLastFirst: 12, unstructuredName: 15 }, 16, hex),
  );
  const tail: Obj = {
    26: `%fixture-${id}`,
    ...(person.urls
      ? { 7: list(person.urls).map((u) => entry(u, { value: 1, type: 2, formattedType: 3 }, 4, hex)) }
      : {}),
    ...(person.emailAddresses
      ? { 10: list(person.emailAddresses).map((e) => entry(e, { value: 1, type: 2, formattedType: 3 }, 6, hex)) }
      : {}),
    ...(person.phoneNumbers
      ? {
          12: list(person.phoneNumbers).map((n) =>
            entry(n, { value: 1, type: 2, canonicalForm: 3, formattedType: 4 }, 7, hex),
          ),
        }
      : {}),
    ...(person.organizations
      ? { 13: list(person.organizations).map((g) => entry(g, { name: 1, title: 3 }, 4, hex)) }
      : {}),
  };
  // The real answer ends an array with an object that holds the fields of higher numbers.
  return [id, meta, names.length ? names : null, null, tail];
}

/** The app's label entry of a People API contact group. */
const groupToApp = (group: Obj): unknown[] => [
  String(group.resourceName ?? '').replace(/^contactGroups\//, ''),
  group.name ?? null,
  // JSPB sends null for an unset count (an empty label).
  typeof group.memberCount === 'number' ? group.memberCount : group.memberCount === null ? null : 0,
  group.groupType === 'SYSTEM_CONTACT_GROUP' ? 1 : 0,
];

/** A `batchexecute` answer with 1 `wrb.fr` row, as the real app gets it. */
function batchAnswer(payload: unknown): FixtureReply {
  const row = JSON.stringify([['wrb.fr', RPC, JSON.stringify(payload), null, null, null, 'generic']]);
  const end = JSON.stringify([['e', 4, null, null, row.length]]);
  return {
    status: 200,
    type: 'application/json; charset=utf-8',
    body: `)]}'\n\n${row.length}\n${row}\n${end.length}\n${end}\n`,
  };
}

export function createContactsWebFixture(o: {
  accounts: () => readonly GoogleFixtureAccount[];
  /** The first cards of each account. Default: 2 cards that name the account. */
  cards?: (account: string) => ContactsWebPerson[];
}): ContactsWebFixture {
  const books = new Map<string, Book>();
  let malformed: ContactsWebMalformed = null;
  let malformedFrom = 0;
  let pageSize = 100;
  const personFaults = new Map<string, ContactsWebPersonFault>();
  let pageFault: number | null = null;

  /** A person as the list answer holds it, with its fault. */
  const listed = (person: ContactsWebPerson): unknown[] => {
    const app = personToApp(person);
    const fault = personFaults.get(person.resourceName);
    if (fault === 'id-form') app[0] = String(app[0]).replace(/^c/, 'x');
    if (fault === 'no-id') app[0] = null;
    return app;
  };

  const book = (account: string): Book => {
    const key = account.toLowerCase();
    let found = books.get(key);
    if (!found) {
      // Every real account shows its system labels (2026-12-06: 5 and 2 labels): the default book has 1.
      found = {
        cards: new Map(),
        groups: [{ resourceName: 'contactGroups/myContacts', name: 'myContacts', groupType: 'SYSTEM_CONTACT_GROUP' }],
      };
      for (const person of (o.cards ?? defaultCards)(key)) found.cards.set(person.resourceName, person);
      books.set(key, found);
    }
    return found;
  };

  /** The list rpc: the page token is the first argument. */
  function people(account: string, args: unknown[]): FixtureReply {
    const cards = [...book(account).cards.values()];
    const token = args[0];
    const match = typeof token === 'string' ? PAGE.exec(token) : null;
    if (token !== null && token !== undefined && !match) return { status: 400, body: '' };
    const start = match ? Number(match[1]) : 0;
    const pageNumber = Math.floor(start / pageSize);
    if (malformed === 'people' && pageNumber >= malformedFrom) return batchAnswer(['changed']);
    if (pageFault !== null && pageNumber === pageFault) return { status: 503, body: 'unavailable' };
    const next = start + pageSize < cards.length ? `fixture-page:${start + pageSize}` : null;
    return batchAnswer([cards.slice(start, start + pageSize).map(listed), null, ...(next ? [next] : [])]);
  }

  const frame = createGoogleAppFixture({
    app: 'contacts',
    title: 'Google Contacts',
    base: '',
    landing: '',
    accounts: o.accounts,
    first: { kind: 'people', body: {} },
    data: () => fixtureJson({ error: 'not found' }, 404),
    appHtml(index, account, token) {
      const groups =
        malformed === 'groups' ? [['bad id!', 'Changed', 1, 0]] : list(book(account.email).groups).map(groupToApp);
      const fReq = JSON.stringify([[[RPC, JSON.stringify([null, null, null, 1, 0, null, 0]), null, 'generic']]]);
      const call = `/u/${index}/_/ContactsUi/data/batchexecute?rpcids=${RPC}&source-path=%2Fu%2F${index}%2F&hl=en&_reqid=1&rt=c`;
      return `<div role="main" id="items"></div>
<script>function AF_initDataCallback() {}</script>
<script>AF_initDataCallback({key: 'ds:0', hash: '1', data:${JSON.stringify([groups]).replace(/</g, '\\u003c')}, sideChannel: {}});</script>
<script>
// The web app's own list call, with the session token that only the page knows.
fetch(${JSON.stringify(call)}, {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8', 'x-same-domain': '1' },
  body: new URLSearchParams({ 'f.req': ${JSON.stringify(fReq)}, at: ${JSON.stringify(token)} }).toString(),
}).then((r) => r.text()).then((answer) => {
  document.getElementById('items').textContent = answer.length + ' bytes';
}).catch(() => undefined);
</script>`;
    },
    post(account, path, query, body, token) {
      if (path !== '_/ContactsUi/data/batchexecute') return undefined;
      const form = new URLSearchParams(body);
      if (form.get('at') !== token) return fixtureJson({ error: 'unauthorized' }, 401);
      let call: unknown;
      try {
        call = JSON.parse(form.get('f.req') ?? '')?.[0]?.[0];
      } catch {
        return { status: 400, body: '' };
      }
      if (!Array.isArray(call) || call[0] !== query.get('rpcids') || typeof call[1] !== 'string')
        return { status: 400, body: '' };
      // Other Contacts and directory reads are other rpcs: the fixture answers them so a test can prove that Brief
      // never calls them.
      if (call[0] !== RPC) return batchAnswer([]);
      return people(account.email, JSON.parse(call[1]) as unknown[]);
    },
  });

  return {
    ...frame,
    put(account, person) {
      book(account).cards.set(person.resourceName, structuredClone(person));
    },
    remove(account, resourceName) {
      book(account).cards.delete(resourceName);
    },
    setGroups: (account, groups) => void (book(account).groups = structuredClone(groups)),
    setMalformed: (kind, opts = {}) => {
      malformed = kind;
      malformedFrom = opts.fromPage ?? 0;
    },
    setPageSize: (size) => void (pageSize = size),
    setPersonFault: (resourceName, fault) =>
      void (fault === null ? personFaults.delete(resourceName) : personFaults.set(resourceName, fault)),
    setPageFault: (page) => void (pageFault = page),
    heal: () => {
      personFaults.clear();
      pageFault = null;
    },
  };
}
