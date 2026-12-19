/**
 * The iCloud Contacts run (add-browser-session-sources task 11.2, source-sync "Bounded Apple Contacts snapshot
 * authority"). Each run reads every card of the address book and commits it in pages of upserts. A run that its page
 * budget ends before the last page keeps its position with the sync token of the read, and the next run with the same
 * token commits from there (make-source-imports-resilient 12.3). Removals come only
 * from the app's own change set after the committed sync token (`deletes.contactIds`), never from a card that a read
 * does not hold: a short or incomplete list deletes nothing (recorded fallback, D5a, until a real removal proves the
 * change set).
 *
 * The contact groups follow the same rule: each complete read gives every group with its members, and only the change
 * set's `deletes.groupIds` removes a held group. A group that a read does not list stays.
 *
 * 1 card of another form, and 1 listed card that iCloud does not give while the sync token stays, are set aside as 1
 * contact, and the other cards are stored (make-source-imports-resilient 12.2). The run's tally pauses this reader when
 * many cards of a read have another form. The retry unit is the next full read of the cards (D6): a due contact that
 * the read gives in its normal form is stored and leaves the list, and a due contact that the address book no longer
 * lists leaves the list with no change.
 */
import { randomUUID } from 'node:crypto';
import { requireSource, type JsonValue, type SourceEnvelope, type SourceMutation } from '../../../source/contract';
import type { SetAsideItem } from '../../../source/itemErrors';
import { observeSourceRead } from '../../../shared/node/sourceReadTrace';
import { BrowserNeedsUpdateError } from '../../../shared/node/browser-session/errors';
import { ItemFaultTally } from '../../shared/itemGuard';
import { mapAppleContactsCard } from '../source-mapper';
import type { RawContact } from '../rawContact.js';
import type { IcloudContactGroup, IcloudContactsReads, IcloudContactsTokens } from '../source-client';

export const ICLOUD_CONTACTS_STREAM = 'apple-contacts-icloud-v1';
/** The most cards, and bytes of cards, that 1 run of the address book may stage. */
export const CONTACTS_SNAPSHOT_MAX_CARDS = 20_000;
export const CONTACTS_SNAPSHOT_MAX_BYTES = 64 * 1024 * 1024;
const PAGE = 100;
/** The due set-aside contacts that 1 run checks, as `SET_ASIDE_RETRY_LIMIT` (make-source-imports-resilient D6). */
const SET_ASIDE_RETRIES = 20;
const CARD_UNREADABLE = 'apple-contacts-card-unreadable';
const CARD_MISSING = 'apple-contacts-card-missing';

export interface IcloudContactsCheckpoint {
  version: 1;
  kind: 'icloud';
  accountKey: string;
  /** The tokens of the last complete read; null before the first. */
  tokens: IcloudContactsTokens | null;
  /**
   * The read that a run left before its last page (make-source-imports-resilient 12.3): the sync token of that read,
   * and the position of the next card to commit. A scheduled run commits a bounded number of pages, so the next run
   * goes on from `next` when the sync token is the same, and starts at the first card when it changed. Absent after
   * the last page of a read.
   */
  read?: { syncToken: string; next: number };
}

export interface IcloudContactsConnectorOptions {
  client: IcloudContactsReads;
  accountId: string;
  accountKey: string;
  generation: number;
  operationId: string;
  phoneRegion: string;
  signal: AbortSignal;
  ports: {
    progress(): { checkpoint: unknown; sequence: number };
    held(keys: readonly string[]): Set<string>;
    /**
     * The contact groups of a complete read, and the group ids that the change set named deleted since the last
     * complete read. Called once, after the last card page and before the terminal page that moves the tokens, so a
     * stop after it reads the same removals again. Not called when the read gives no group list.
     */
    groups?(facts: { groups: IcloudContactGroup[]; removed: string[] }): void;
    /** The set-aside items whose next try is due, oldest first (`setAsidePorts`, make-source-imports-resilient D6). */
    dueSetAside?(limit: number): ReadonlyArray<SetAsideItem & { tries: number }>;
  };
}

export class IcloudContactsSourceConnector {
  readonly id = 'apple-contacts';
  readonly source = 'apple-contacts' as const;
  constructor(private readonly o: IcloudContactsConnectorOptions) {}

  async initialize(): Promise<void> {
    requireSource((await this.o.client.account()) === this.o.accountKey, 'contacts-store-mismatch');
  }

  async *backfill(): AsyncIterable<SourceEnvelope> {
    const o = this.o;
    const progress = o.ports.progress();
    let sequence = progress.sequence;
    const saved = progress.checkpoint as Partial<IcloudContactsCheckpoint> | null;
    let checkpoint: IcloudContactsCheckpoint =
      saved?.version === 1 && saved.kind === 'icloud' && saved.accountKey === o.accountKey
        ? (saved as IcloudContactsCheckpoint)
        : { version: 1, kind: 'icloud', accountKey: o.accountKey, tokens: null };
    const emit = (
      mutations: SourceMutation[],
      terminal: boolean,
      items: { setAside?: readonly SetAsideItem[]; restored?: readonly string[] } = {},
    ): SourceEnvelope => ({
      contractVersion: 1,
      source: 'apple-contacts',
      accountId: o.accountId,
      streamId: ICLOUD_CONTACTS_STREAM,
      ingestionOperationId: o.operationId,
      generation: o.generation,
      batchId: randomUUID(),
      sequence: ++sequence,
      checkpoint: checkpoint as unknown as JsonValue,
      type: 'batch',
      terminal,
      mutations,
      ...(items.setAside?.length ? { setAside: [...items.setAside] } : {}),
      ...(items.restored?.length ? { restored: items.restored.map((key) => ({ kind: 'contact' as const, key })) } : {}),
    });
    yield emit([], false);
    // The removals since the last complete read: the change set's own proof.
    let removedGroups: string[] = [];
    if (checkpoint.tokens) {
      const since = await o.client.removedSince(checkpoint.tokens);
      if (!('expired' in since)) removedGroups = since.removedGroups ?? [];
      if (!('expired' in since) && since.removed.length > 0) {
        const held = o.ports.held([...new Set(since.removed)]);
        const deletes = [...held].map((nativeKey): SourceMutation => ({ type: 'delete', nativeKey }));
        for (let i = 0; i < deletes.length; i += PAGE) yield emit(deletes.slice(i, i + PAGE), false);
      }
    }
    o.signal.throwIfAborted();
    const read = await o.client.cards();
    const bad = read.bad ?? [];
    const missing = read.missing ?? [];
    const keyedBad = bad.filter((key): key is string => key !== null);
    // Every card the address book lists must be in the read, stored or set aside: a short read is a changed web app,
    // never data. A card of another form with no id is in `missing` too.
    if (read.cards.length + keyedBad.length + missing.length !== read.listed)
      throw new BrowserNeedsUpdateError('icloud.contacts.cards');
    observeSourceRead('icloud.contacts.cards');
    // 1 tally for the run: many cards of another form, or many listed cards that iCloud does not give, mean a changed
    // card read (D2, review S2). Every listed card counts as 1 read before the failures, so a few odd cards of a large
    // address book never stop the account (review M1). A card of another form with no id is in `missing`: it counts
    // there once.
    const tally = new ItemFaultTally();
    tally.read('contact', read.listed);
    for (const key of keyedBad) tally.failed('contact', CARD_UNREADABLE, key);
    for (const key of missing) tally.failed('contact', CARD_MISSING, key);
    tally.check();
    const setAside: SetAsideItem[] = [
      ...keyedBad.map((key): SetAsideItem => ({ kind: 'contact', key, code: CARD_UNREADABLE })),
      ...missing.map((key): SetAsideItem => ({ kind: 'contact', key, code: CARD_MISSING })),
    ];
    // The contacts that earlier runs set aside and that are due (D6). Their retry is this full read of the cards.
    const aside = new Set(setAside.map((item) => item.key));
    const due = new Set(
      (o.ports.dueSetAside?.(SET_ASIDE_RETRIES) ?? [])
        .filter((item) => item.kind === 'contact' && !aside.has(item.key))
        .map((item) => item.key),
    );
    // A due contact that the address book no longer lists leaves the list with no change: absence never deletes.
    const cardIds = new Set(read.cards.map((card) => card.identifier));
    const gone = [...due].filter((key) => !cardIds.has(key));
    // The groups go before the terminal page moves the tokens: the change set's group removals are read only once.
    const groups = (): void => {
      if (read.groups) o.ports.groups?.({ groups: read.groups, removed: removedGroups });
    };
    // A run that the page budget ended before the last page left its position with the sync token of its read
    // (make-source-imports-resilient 12.3). With the same token the address book did not change, so this run goes on
    // from that card. A changed token starts the read again at the first card.
    const left = checkpoint.read;
    const from = left && left.syncToken === read.syncToken && left.next < read.cards.length ? left.next : 0;
    // The set-aside contacts and the contacts that left the list ride on the first card page of the run. A due
    // contact that the read gives in its normal form leaves the list with the page that stores it; one that an earlier
    // run of the same read stored leaves it with the first page.
    let first = true;
    const pageItems = (cards: readonly RawContact[]) => {
      const keys = (first ? read.cards.slice(0, from) : []).concat(cards).map((card) => card.identifier);
      const back = keys.filter((key) => due.has(key));
      const items = first ? { setAside, restored: [...gone, ...back] } : { restored: back };
      first = false;
      return items;
    };
    for (let i = from; i < read.cards.length; i += PAGE) {
      o.signal.throwIfAborted();
      const last = i + PAGE >= read.cards.length;
      if (last) {
        groups();
        const { read: _done, ...rest } = checkpoint;
        checkpoint = { ...rest, tokens: { syncToken: read.syncToken, prefToken: read.prefToken } };
      } else {
        checkpoint = { ...checkpoint, read: { syncToken: read.syncToken, next: i + PAGE } };
      }
      const cards = read.cards.slice(i, i + PAGE);
      yield emit(
        cards.map((card): SourceMutation => ({ type: 'upsert', payload: mapAppleContactsCard(card, o.phoneRegion) })),
        last,
        pageItems(cards),
      );
    }
    if (read.cards.length === 0) {
      groups();
      const { read: _done, ...rest } = checkpoint;
      checkpoint = { ...rest, tokens: { syncToken: read.syncToken, prefToken: read.prefToken } };
      yield emit([], true, pageItems([]));
    }
  }
}
