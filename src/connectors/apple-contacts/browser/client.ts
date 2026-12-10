/**
 * Apple Contacts acquisition through the account's signed-in iCloud web app (add-browser-session-sources D5, D5a, D7,
 * D8, task 11.2). The client calls the Contacts app's own service from inside the app's page (`createIcloudSession`):
 * `co/startup` for the tokens, the order of every card id and the contact groups, `co/contacts/card/` for the cards by
 * offset, and `co/changeset` for the card and group removals after a sync token.
 *
 * Read only: every request is checked against `ICLOUD_CONTACTS_CALLS` before it starts. `co/changeset` is a POST with no
 * body: the app's own sync read, which changes nothing. A lost session throws `BrowserSignInNeededError`; an answer of
 * another form throws `BrowserNeedsUpdateError`. 1 card of another form, and 1 listed card that the pages do not give
 * while the sync token stays, are returned in `bad` and `missing` (make-source-imports-resilient 12.2).
 */
import type { Page } from '../../../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError } from '../../../shared/node/browser-session/errors';
import { createIcloudSession, IcloudUnavailableError } from '../../../shared/node/browser-session/icloud';
import type { Pacer } from '../../../shared/node/browser-session/pacing';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins';
import { parseItems, parseShape } from '../../../shared/node/browser-session/shape';
import type { RawContact } from '../rawContact.js';
import type { IcloudContactsReads } from '../source-client';
import {
  icloudCardKey,
  icloudCardPageFrame,
  icloudCardShape,
  icloudChangesetShape,
  icloudStartupShape,
  type IcloudCard,
} from './shapes';

/** The Contacts calls that acquisition may make. None of them changes a card. */
export const ICLOUD_CONTACTS_CALLS: readonly string[] = Object.freeze([
  'GET /co/startup',
  'GET /co/contacts/card/',
  'POST /co/changeset',
]);
/** Cards of 1 card page. */
export const ICLOUD_CONTACTS_PAGE = 200;
const ORDER = { locale: 'en_US', order: 'last,first' };
/**
 * A read whose card pages do not give more than this many listed cards, and more than this share of the list, with
 * the same sync token, is a changed app and not a few missing cards: the same rule as the run's fault tally (D2).
 */
const SHORT_READ_MIN = 3;
const SHORT_READ_SHARE = 0.25;
/**
 * The card fields that hold content. A read whose cards have none of them has changed form: it would store blank
 * cards. 1 sparse card passes when another card of the read has a known field.
 */
const CARD_CONTENT: readonly (keyof IcloudCard)[] = [
  'prefix',
  'firstName',
  'middleName',
  'lastName',
  'suffix',
  'nickName',
  'companyName',
  'department',
  'jobTitle',
  'birthday',
  'phones',
  'emailAddresses',
  'urls',
  'streetAddresses',
  'IMs',
  'profiles',
  'relatedNames',
  'dates',
];

/**
 * The address book changed during the paged read (an ordinary edit in iCloud). The code is the retryable
 * `icloud-unavailable`: the run stores nothing of the read and the next run reads every card again.
 */
export class IcloudContactsChangedError extends IcloudUnavailableError {
  constructor() {
    super(null);
    this.name = 'IcloudContactsChangedError';
    this.message = 'the iCloud address book changed during the read';
  }
}

export interface IcloudContactsClientOptions {
  origins: ProviderOriginSet;
  pacer: Pacer;
  signal: AbortSignal;
  account: string;
  beforeRequest?: () => void;
}

/** iCloud's label words, as Contacts.app shows them ("MOBILE" → "mobile"); a custom label stays as it is. */
function labelOf(label: string | undefined): string | null {
  if (!label) return null;
  // Apple's own label form, `_$!<Mobile>!$_`, and iCloud's upper-case words name the built-in labels.
  const inner = /^_\$!<(.+)>!\$_$/.exec(label)?.[1];
  const word = inner ?? label;
  if (word.toUpperCase() === 'IPHONE') return 'iPhone';
  if (inner || /^(HOME|WORK|OTHER|MOBILE|MAIN|PAGER|SCHOOL|HOMEPAGE|HOME FAX|WORK FAX)$/.test(word))
    return word.toLowerCase();
  return label;
}

const date = (value: string | undefined): string | null =>
  value && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null;

/** An iCloud card as the Contacts.framework card that the mapper reads. */
export function rawContactOf(card: IcloudCard): RawContact {
  return {
    identifier: card.contactId,
    givenName: card.firstName ?? '',
    familyName: card.lastName ?? '',
    middleName: card.middleName ?? '',
    nickname: card.nickName ?? '',
    namePrefix: card.prefix ?? '',
    nameSuffix: card.suffix ?? '',
    organizationName: card.companyName ?? '',
    jobTitle: card.jobTitle ?? '',
    departmentName: card.department ?? '',
    emailAddresses: (card.emailAddresses ?? []).map((e) => ({ label: labelOf(e.label), value: e.field })),
    phoneNumbers: (card.phones ?? []).map((p) => ({ label: labelOf(p.label), value: p.field })),
    urlAddresses: (card.urls ?? []).map((u) => u.field),
    postalAddresses: (card.streetAddresses ?? []).map((a) =>
      [a.field.street, [a.field.city, a.field.state, a.field.postalCode].filter(Boolean).join(' '), a.field.country]
        .filter((line) => line && line.trim())
        .join('\n'),
    ),
    birthday: date(card.birthday),
    socialProfiles: (card.profiles ?? []).map((p) => ({
      label: labelOf(p.label),
      service: typeof p.field === 'string' ? p.field : '',
      username: p.user ?? '',
      url: p.url ?? '',
    })),
    instantMessageAddresses: (card.IMs ?? []).map((m) => ({
      label: labelOf(m.label),
      service: m.field.IMService ?? '',
      username: m.field.userName,
    })),
    contactRelations: (card.relatedNames ?? []).map((r) => ({ label: labelOf(r.label), name: r.field })),
    dates: (card.dates ?? []).flatMap((d) => {
      const value = date(d.field);
      return value ? [{ label: labelOf(d.label), date: value }] : [];
    }),
    imageData: null,
    modifiedAtMs: card.dateModified ? Date.parse(card.dateModified) || 0 : 0,
  };
}

export function createIcloudContactsBrowserClient(page: Page, o: IcloudContactsClientOptions): IcloudContactsReads {
  const session = createIcloudSession(page, {
    origins: o.origins,
    account: o.account,
    pacer: o.pacer,
    signal: o.signal,
    where: 'icloud.contacts',
    ...(o.beforeRequest ? { beforeRequest: o.beforeRequest } : {}),
    assertCall: (method, service, path) => {
      if (service !== 'contacts' || !ICLOUD_CONTACTS_CALLS.includes(`${method} ${path}`))
        throw new Error('icloud-contacts-call-not-allowed');
    },
  });
  return {
    async account() {
      return (await session.open()).address;
    },
    async cards() {
      const startup = await session.call('contacts', { method: 'GET', path: '/co/startup', query: ORDER });
      if (startup.status !== 200) throw new BrowserNeedsUpdateError('icloud.contacts.startup');
      const start = parseShape(icloudStartupShape, startup.json, 'icloud.contacts.startup');
      // An empty id names no card that Brief can read again; a card with it is a card of another form.
      const order = [...new Set(start.contactsOrder)].filter((id) => id.length > 0);
      const listed = order.length;
      const cards = new Map<string, IcloudCard>();
      // The cards of another form: the ids, and the count of those with no usable id (make-source-imports-resilient
      // 12.2). The connector sets each aside, and its run's tally stops the account when many cards have another form.
      const badKeys = new Set<string>();
      let unkeyed = 0;
      for (let offset = 0; offset < listed; offset += ICLOUD_CONTACTS_PAGE) {
        const response = await session.call('contacts', {
          method: 'GET',
          path: '/co/contacts/card/',
          query: {
            offset: String(offset),
            limit: String(ICLOUD_CONTACTS_PAGE),
            syncToken: start.syncToken,
            prefToken: start.prefToken,
            ...ORDER,
          },
        });
        if (response.status !== 200) throw new BrowserNeedsUpdateError('icloud.contacts.cards');
        // The frame of the page first, then each card on its own: 1 card of another form does not fail the page.
        const { items: page, bad } = parseItems(
          { frame: icloudCardPageFrame, items: (frame) => frame.contacts, item: icloudCardShape, key: icloudCardKey },
          response.json,
          'icloud.contacts.cards',
        );
        for (const card of page) cards.set(card.contactId, card);
        for (const entry of bad) {
          if (entry.key === null) unkeyed += 1;
          else badKeys.add(entry.key);
        }
        if (page.length + bad.length === 0) break;
      }
      for (const key of badKeys) cards.delete(key);
      const listedIds = new Set(order);
      const served = new Set([...cards.keys(), ...badKeys]);
      const missing = order.filter((id) => !served.has(id));
      const extra = [...served].filter((id) => !listedIds.has(id)).length;
      // A card added or removed during the paged read moves the offsets, so the pages hold more or fewer cards than
      // the startup listed. When the address book's sync token moved since the startup read, an edit raced the read:
      // a retryable result, and the next run reads every card again. With the same token, a card that the pages do not
      // give concerns that card only: it is set aside, and the next full read tries it again (make-source-imports-
      // resilient 12.2). Cards that the list does not name, or many listed cards that the pages do not give, are a
      // changed app.
      if (missing.length > 0 || extra > 0) {
        const again = await session.call('contacts', { method: 'GET', path: '/co/startup', query: ORDER });
        if (again.status !== 200) throw new BrowserNeedsUpdateError('icloud.contacts.startup');
        if (parseShape(icloudStartupShape, again.json, 'icloud.contacts.startup').syncToken !== start.syncToken)
          throw new IcloudContactsChangedError();
        if (extra > 0 || (missing.length > SHORT_READ_MIN && missing.length > listed * SHORT_READ_SHARE))
          throw new BrowserNeedsUpdateError('icloud.contacts.cards');
      }
      const read = [...cards.values()];
      if (read.length > 0 && !read.some((card) => CARD_CONTENT.some((key) => card[key] !== undefined)))
        throw new BrowserNeedsUpdateError('icloud.contacts.cards');
      // Groups whose member lists are all missing while the book has cards: the member field changed its name. It
      // would read as groups with no member. 1 group with no list among groups that have one is an empty group.
      if (listed > 0 && start.groups.length > 0 && !start.groups.some((group) => group.contactIds !== undefined))
        throw new BrowserNeedsUpdateError('icloud.contacts.groups');
      const bad: Array<string | null> = [...badKeys, ...Array.from({ length: unkeyed }, () => null)];
      return {
        cards: read.map(rawContactOf),
        listed,
        ...(bad.length > 0 ? { bad } : {}),
        ...(missing.length > 0 ? { missing } : {}),
        syncToken: start.syncToken,
        prefToken: start.prefToken,
        groups: start.groups.map((group) => ({
          id: group.groupId,
          name: group.name,
          memberIds: group.contactIds ?? [],
        })),
      };
    },
    async removedSince(tokens) {
      const response = await session.call('contacts', {
        method: 'POST',
        path: '/co/changeset',
        query: { syncToken: tokens.syncToken, prefToken: tokens.prefToken, ...ORDER },
      });
      // The provider no longer knows the tokens: the next run reads every card again.
      if (response.status === 400 || response.status === 410 || response.status === 412) return { expired: true };
      if (response.status !== 200) throw new BrowserNeedsUpdateError('icloud.contacts.changeset');
      const changes = parseShape(icloudChangesetShape, response.json, 'icloud.contacts.changeset');
      return {
        removed: changes.deletes?.contactIds ?? [],
        removedGroups: changes.deletes?.groupIds ?? [],
        syncToken: changes.syncToken ?? tokens.syncToken,
        prefToken: changes.prefToken ?? tokens.prefToken,
      };
    },
  };
}
