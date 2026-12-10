/**
 * The Apple Contacts acquisition seam (add-browser-session-sources D14, task 11.1). `runAppleContactsSource` reads
 * Apple Contacts only through `IcloudContactsReads`: the iCloud Contacts web app in the signed-in browser
 * (`createIcloudContactsBrowserClient`, browser/client.ts). It gives every card of the address book, and the removals
 * that the app's change set gives after a sync token.
 *
 * The cards are the mapper's existing input type (`RawContact`), so the payload, the mapper and the repository do not
 * change.
 */
import type { RawContact } from './rawContact.js';

/** The sync point of the iCloud address book: the app's own sync and preference tokens. */
export interface IcloudContactsTokens {
  syncToken: string;
  prefToken: string;
}

/** 1 contact group of the address book: its iCloud id, its name and the card ids of its members. */
export interface IcloudContactGroup {
  id: string;
  name: string;
  memberIds: string[];
}

export interface IcloudContactsCards extends IcloudContactsTokens {
  cards: RawContact[];
  /**
   * The count of cards that the address book lists. The read is complete when `cards`, the keyed `bad` cards and
   * `missing` hold them all.
   */
  listed: number;
  /**
   * The cards of another form, each with its id or null when it has no usable id (make-source-imports-resilient
   * 12.2). The connector sets each aside as 1 contact. A card with no id is also in `missing`.
   */
  bad?: Array<string | null>;
  /**
   * The card ids that the address book lists and that the card pages did not give, while the sync token stayed the
   * same during the read (make-source-imports-resilient 12.2). The connector sets each aside as 1 contact.
   */
  missing?: string[];
  /**
   * Every contact group of the address book, from the same startup answer as the tokens. Absent: the read gives no
   * group facts, and the run publishes none (held groups stay).
   */
  groups?: IcloudContactGroup[];
}

export interface IcloudContactsReads {
  /** The signed-in Apple Account's address, lower case. */
  account(): Promise<string>;
  /** Every card of the address book, with the tokens of this read. */
  cards(): Promise<IcloudContactsCards>;
  /**
   * The card ids (`removed`) and the group ids (`removedGroups`) that the address book removed after `tokens`, and the
   * tokens after them. `expired` when the provider no longer knows the tokens.
   */
  removedSince(
    tokens: IcloudContactsTokens,
  ): Promise<({ removed: string[]; removedGroups?: string[] } & IcloudContactsTokens) | { expired: true }>;
}
