/**
 * The iCloud Contacts client against changed answers, with no browser: the iCloud session is a stub that gives
 * `co/startup` and each card page the cards of the test. A changed answer stops the account with
 * `BrowserNeedsUpdateError`; it never reads as blank cards.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Page } from '../../../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError } from '../../../shared/node/browser-session/errors';
import {
  IcloudUnavailableError,
  type IcloudContext,
  type IcloudRequest,
  type IcloudSession,
} from '../../../shared/node/browser-session/icloud';
import type { Pacer } from '../../../shared/node/browser-session/pacing';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins';
import { createIcloudContactsBrowserClient } from './client';

const ME = 'ada@icloud.example';
const stub = vi.hoisted(() => ({
  cards: [] as Array<Record<string, unknown>>,
  /** The `groups` of `co/startup`; `undefined` leaves the key out. */
  groups: [] as unknown,
  changeset: {} as Record<string, unknown>,
  /** The card pages hold this many cards fewer than the startup lists (a card removed during the paged read). */
  missing: 0,
  /** Each startup read after the first gives a new sync token (the address book changed). */
  moving: false,
  startups: 0,
}));

vi.mock('../../../shared/node/browser-session/icloud', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../shared/node/browser-session/icloud')>()),
  createIcloudSession: (): IcloudSession => ({
    open: async () => ({ address: ME, dataProtection: false }) as IcloudContext,
    reset: () => undefined,
    call: async (_service, request: IcloudRequest) => {
      if (request.path === '/co/startup')
        return {
          status: 200,
          json: {
            syncToken: stub.moving ? `s${++stub.startups}` : 's1',
            prefToken: 'p1',
            contactsOrder: stub.cards.map((c) => c.contactId),
            ...(stub.groups === undefined ? {} : { groups: stub.groups }),
          },
          text: null,
        };
      if (request.path === '/co/changeset') return { status: 200, json: stub.changeset, text: null };
      const offset = Number(request.query?.offset ?? 0);
      const limit = Number(request.query?.limit ?? 200);
      const held = stub.cards.slice(0, stub.cards.length - stub.missing);
      return { status: 200, json: { contacts: held.slice(offset, offset + limit) }, text: null };
    },
    asset: async () => Buffer.alloc(0),
    bytes: async () => null,
  }),
}));

const client = () =>
  createIcloudContactsBrowserClient({} as Page, {
    origins: {} as ProviderOriginSet,
    pacer: {} as Pacer,
    signal: new AbortController().signal,
    account: ME,
  });

describe('iCloud Contacts client: changed answers', () => {
  // Value: protects=held cards keep their names, addresses and numbers when the card form changes; fails_when=cards
  // whose fields are all renamed read as blank cards and every run writes them again; why_new=second review pass
  // 2026-12-07; seam=createIcloudContactsBrowserClient.cards
  it('stops with needs-update when no card of the read has a known field, and keeps a sparse real card', async () => {
    stub.cards = [
      { contactId: 'c-1', etag: 'e1', givenName: 'Ada', emails: [{ field: 'ada@example.com' }] },
      { contactId: 'c-2', etag: 'e2', familyName: 'Berg', telephones: [{ field: '+1 555 0100' }] },
    ];
    await expect(client().cards()).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
    // A card with 1 known field among cards with none still reads.
    stub.cards = [
      { contactId: 'c-1', etag: 'e1' },
      { contactId: 'c-2', companyName: 'Northwind' },
    ];
    const read = await client().cards();
    expect(read.cards.map((c) => c.organizationName)).toEqual(['', 'Northwind']);
    // An account with no cards still reads as empty.
    stub.cards = [];
    expect((await client().cards()).cards).toEqual([]);
  });

  // Value: protects=the user's iCloud contact groups and their members; fails_when=the client drops the startup's
  // groups, or reads a group list of another form as no groups (which a complete snapshot would turn into removals);
  // why_new=parity with the removed local reader, 2026-12-08; seam=createIcloudContactsBrowserClient.cards
  it('reads the contact groups of the startup answer, and stops with needs-update on a group list of another form', async () => {
    stub.cards = [{ contactId: 'c-1', firstName: 'Ada' }];
    stub.groups = [
      { groupId: 'g-1', etag: 'e', name: 'Family', contactIds: ['c-1', 'c-9'] },
      { groupId: 'g-2', etag: 'e', name: 'Empty', contactIds: [] },
    ];
    expect((await client().cards()).groups).toEqual([
      { id: 'g-1', name: 'Family', memberIds: ['c-1', 'c-9'] },
      { id: 'g-2', name: 'Empty', memberIds: [] },
    ]);
    // 1 group with no member list among groups that have one reads as a group with no member.
    stub.groups = [
      { groupId: 'g-1', name: 'Family', contactIds: ['c-1'] },
      { groupId: 'g-2', name: 'Empty' },
    ];
    expect((await client().cards()).groups?.[1]).toEqual({ id: 'g-2', name: 'Empty', memberIds: [] });
    // No group list, a group with no id, or groups of which none has a member list: the form changed.
    for (const groups of [
      undefined,
      null,
      { groupId: 'g-1' },
      [{ name: 'Family', contactIds: ['c-1'] }],
      [{ groupId: 'g-1', title: 'Family', contactIds: ['c-1'] }],
      [{ groupId: 'g-1', name: 'Family', members: ['c-1'] }],
    ]) {
      stub.groups = groups;
      await expect(client().cards(), JSON.stringify(groups)).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
    }
    // No group at all is a real empty list.
    stub.groups = [];
    expect((await client().cards()).groups).toEqual([]);
  });

  // Value: protects=the 4 Apple sources keep running through an ordinary edit in iCloud; fails_when=a card added or
  // removed during the paged read stops the Apple Account as a changed app; why_new=second review pass open item,
  // 2026-12-08; seam=createIcloudContactsBrowserClient.cards
  it('reads a card list that changed during the paged read as a retryable result, and a short read as needs-update', async () => {
    stub.cards = [
      { contactId: 'c-1', firstName: 'Ada' },
      { contactId: 'c-2', firstName: 'Bo' },
    ];
    stub.missing = 1;
    // The address book moved on since the startup read: an edit raced the read. The next run reads it again.
    stub.moving = true;
    const raced = await client()
      .cards()
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(raced).toBeInstanceOf(IcloudUnavailableError);
    expect(raced).not.toBeInstanceOf(BrowserNeedsUpdateError);
    // The same read with no change at iCloud: 1 listed card that the pages do not give concerns that card only. It is
    // returned as missing, and the read goes on (make-source-imports-resilient 12.2).
    stub.moving = false;
    const read = await client().cards();
    expect(read.cards.map((c) => c.identifier)).toEqual(['c-1']);
    expect(read.missing).toEqual(['c-2']);
    expect(read.listed).toBe(2);
    // Most listed cards missing with no change at iCloud: the pages of the app changed.
    stub.cards = [1, 2, 3, 4, 5, 6].map((n) => ({ contactId: `c-${n}`, firstName: `Name ${n}` }));
    stub.missing = 4;
    await expect(client().cards()).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
    stub.missing = 0;
    stub.cards = [];
  });

  // Value: protects=1 odd card does not stop the Apple Account; fails_when=1 card of another form fails the whole card
  // page; why_new=make-source-imports-resilient 12.2; seam=createIcloudContactsBrowserClient.cards
  it('returns 1 card of another form with its id, and reads the other cards of the page', async () => {
    stub.cards = [
      { contactId: 'c-1', firstName: 'Ada' },
      { contactId: 'c-2', firstName: 'Bo', IMs: [{ field: { IMService: 'Skype' } }] },
      { contactId: '', firstName: 'No id' },
    ];
    const read = await client().cards();
    expect(read.cards.map((c) => c.identifier)).toEqual(['c-1']);
    // The card with no usable id is returned with no key; an empty id in the list is not a card to read again.
    expect(read.bad).toEqual(['c-2', null]);
    expect(read.missing).toBeUndefined();
    expect(read.listed).toBe(2);
    stub.cards = [];
  });

  // Value: protects=a group removed at iCloud leaves Brief; fails_when=the change set's group deletes are dropped;
  // why_new=parity with the removed local reader, 2026-12-08; seam=createIcloudContactsBrowserClient.removedSince
  it('gives the group ids that the change set names deleted', async () => {
    stub.changeset = { syncToken: 's2', prefToken: 'p1', deletes: { contactIds: ['c-1'], groupIds: ['g-1'] } };
    expect(await client().removedSince({ syncToken: 's1', prefToken: 'p1' })).toEqual({
      removed: ['c-1'],
      removedGroups: ['g-1'],
      syncToken: 's2',
      prefToken: 'p1',
    });
    stub.changeset = {};
    expect(await client().removedSince({ syncToken: 's1', prefToken: 'p1' })).toEqual({
      removed: [],
      removedGroups: [],
      syncToken: 's1',
      prefToken: 'p1',
    });
    stub.changeset = { deletes: { groupIds: 'g-1' } };
    await expect(client().removedSince({ syncToken: 's1', prefToken: 'p1' })).rejects.toBeInstanceOf(
      BrowserNeedsUpdateError,
    );
  });
});
