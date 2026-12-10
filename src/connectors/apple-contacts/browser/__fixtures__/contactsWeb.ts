/**
 * The fixture iCloud Contacts service (add-browser-session-sources D10, task 11.2): `co/startup`,
 * `co/contacts/card/` and `co/changeset`, in the form of the real answers (2026-12-06), on the app's fixture host.
 * A sync token names the change number of its read; the change set lists the cards and the contact groups removed
 * after it. All values are invented.
 */
import type { FixtureReply, FixtureRoute } from '../../../../shared/node/browser-session/testing/fixturePageServer';

export interface FixtureCard {
  contactId: string;
  firstName?: string;
  lastName?: string;
  companyName?: string;
  emailAddresses?: Array<{ field: string; label?: string }>;
  phones?: Array<{ field: string; label?: string }>;
}

/** 1 contact group, as `co/startup` lists it (2026-12-08): its id, its name and its members' card ids. */
export interface FixtureGroup {
  groupId: string;
  name: string;
  contactIds: string[];
}

export interface IcloudContactsWebFixture {
  route: FixtureRoute;
  put(card: FixtureCard): void;
  remove(contactId: string): void;
  /** Adds a contact group or changes it. */
  putGroup(group: FixtureGroup): void;
  /** Removes a contact group; the change set lists it in `deletes.groupIds`. */
  removeGroup(groupId: string): void;
  calls(): string[];
  /** The card pages answer only `n` cards of the list (a short read). */
  shortRead(n: number | null): void;
  /**
   * Fault hooks of the item resilience suite (make-source-imports-resilient 12.1). `im-no-user`: the card pages give the
   * card with an IM entry that has no `userName`. `never-served`: `co/startup` lists the card id, and the card pages
   * never give the card. Neither fault changes the sync token.
   */
  setCardFault(contactId: string, fault: IcloudContactsCardFault): void;
  /** The card pages answer in another form (no `contacts` list). */
  setMalformedCards(on: boolean): void;
  /** Removes every fault: the card pages give every card in its normal form. The sync token stays. */
  heal(): void;
}

export type IcloudContactsCardFault = 'im-no-user' | 'never-served';

export function createIcloudContactsWebFixture(): IcloudContactsWebFixture {
  const cards = new Map<string, FixtureCard>();
  const removed: Array<{ change: number; id: string }> = [];
  const groups = new Map<string, FixtureGroup>();
  const removedGroups: Array<{ change: number; id: string }> = [];
  let change = 0;
  let short: number | null = null;
  const faults = new Map<string, IcloudContactsCardFault>();
  let malformedCards = false;
  const calls: string[] = [];
  const json = (body: unknown): FixtureReply => ({ type: 'application/json', body: JSON.stringify(body) });
  const full = (c: FixtureCard) => ({
    etag: 'e1',
    isCompany: false,
    normalized: 'n',
    ...c,
    ...(faults.get(c.contactId) === 'im-no-user' ? { IMs: [{ label: 'HOME', field: { IMService: 'Skype' } }] } : {}),
  });
  return {
    setCardFault: (id, fault) => void faults.set(id, fault),
    setMalformedCards: (on) => void (malformedCards = on),
    heal() {
      faults.clear();
      malformedCards = false;
    },
    put: (card) => void (cards.set(card.contactId, card), change++),
    remove(id) {
      cards.delete(id);
      removed.push({ change: ++change, id });
    },
    putGroup: (group) => void (groups.set(group.groupId, { ...group, contactIds: [...group.contactIds] }), change++),
    removeGroup(id) {
      groups.delete(id);
      removedGroups.push({ change: ++change, id });
    },
    calls: () => [...calls],
    shortRead: (n) => void (short = n),
    route(request) {
      if (request.provider !== 'apple' || request.app !== 'icloud') return undefined;
      const url = new URL(request.path, 'http://fixture.invalid');
      if (!url.pathname.startsWith('/co/')) return undefined;
      calls.push(`${request.method} ${url.pathname}`);
      const order = [...cards.keys()];
      if (url.pathname === '/co/startup' && request.method === 'GET')
        return json({
          syncToken: `sync-${change}`,
          prefToken: 'pref-1',
          contactsOrder: order,
          contacts: order.slice(0, 500).map((id) => full(cards.get(id)!)),
          groups: [...groups.values()].map((g) => ({ etag: 'g1', ...g })),
          meCardId: null,
        });
      if (url.pathname === '/co/contacts/card/' && request.method === 'GET') {
        const offset = Number(url.searchParams.get('offset') ?? 0);
        const limit = Number(url.searchParams.get('limit') ?? 50);
        if (!url.searchParams.get('syncToken')) return { status: 400, ...json({ errorCode: '400' }) };
        const list = order.slice(0, short ?? order.length).filter((id) => faults.get(id) !== 'never-served');
        const page = list.slice(offset, offset + limit).map((id) => full(cards.get(id)!));
        return json(malformedCards ? { cards: page } : { contacts: page });
      }
      if (url.pathname === '/co/changeset' && request.method === 'POST') {
        const after = Number((url.searchParams.get('syncToken') ?? 'sync-0').replace('sync-', ''));
        const ids = removed.filter((r) => r.change > after).map((r) => r.id);
        const groupIds = removedGroups.filter((r) => r.change > after).map((r) => r.id);
        return json(
          ids.length || groupIds.length
            ? {
                syncToken: `sync-${change}`,
                prefToken: 'pref-1',
                deletes: { ...(ids.length ? { contactIds: ids } : {}), ...(groupIds.length ? { groupIds } : {}) },
              }
            : {},
        );
      }
      return { status: 404, body: '' };
    },
  };
}
