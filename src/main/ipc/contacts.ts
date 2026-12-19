/**
 * Contacts requests (ipc-boundary spec): the Contacts list and page, a
 * Contact's composition and the user's decisions about it, and the Apple and
 * Google source cards. Arguments arrive validated by the registry.
 */
import type { Db } from '../../db/index.js';
import { listContacts } from '../../db/contacts/contacts.js';
import {
  ContactDecisionError,
  listContactDecisions,
  recordContactMerge,
  recordContactSplit,
  recordContactUndo,
  type ContactDecisionVersion,
  type ContactDecisionWork,
} from '../../db/contacts/contactDecisions.js';
import { setContactKind } from '../../db/contacts/contactEntityKind.js';
import { recordContactNameMatchDecision } from '../../db/contacts/contactNameMatchDecision.js';
import { getContactForSourceCard } from '../../db/contacts/contactRelations.js';
import { writeWithoutHolding } from '../../db/writeRetry.js';
import type { ReaderPort } from '../workers/reader-protocol.js';
import { resolveContactId } from '../../db/contacts/contactClustering.js';
import {
  deleteContact,
  resetContactDetails,
  setContactHidden,
  updateContactProfile,
} from '../../db/contacts/contactProfiles.js';
import {
  attachIdentity,
  createContact,
  detachIdentity,
  parseIdentity,
  setIdentityHolders,
} from '../../db/contacts/contactShares.js';
import { clearContactReplyDraft, setContactReplyChannel } from '../../db/contacts/contactReplyChannels.js';
import { listAppleSourceCards, getAppleSourceCard } from '../../db/apple/appleContactsCards.js';
import { googleCardAccounts, listGoogleSourceCards, getGoogleSourceCard } from '../../db/google/googleContactsCards.js';
import type { DomainHandlers } from './registry.js';

/** The requests this module answers, derived from its handler object (no hand-kept list). */
export type ContactsRequest = keyof ReturnType<typeof createContactsIpc>;

export interface ContactsIpcDeps {
  /** Absent until the database is open; every handler refuses before that. */
  db: () => Db | null | undefined;
  /**
   * Answers the People list and a Contact's page off the main process
   * (move-list-reads-off-main); asked only once the database is open.
   */
  reader: () => ReaderPort;
  /** Contacts changed: refresh mounted views (src/shared/web/sourceDataChange.ts). */
  announceContactsChanged: () => void;
  /**
   * Run the clustering pass a committed decision owes in the backfill worker,
   * which owns Contact projection (refactoring-roadmap-2026-10 D8). Resolves
   * when the pass ran; a worker that has exited is forked again.
   */
  cluster: (work: ContactDecisionWork) => Promise<unknown>;
  now?: () => number;
  /** The Mac's region, for reading a phone number the user types (src/shared/node/phone.ts). */
  region?: () => string;
}

export function createContactsIpc(deps: ContactsIpcDeps) {
  const now = deps.now ?? Date.now;
  const region = deps.region ?? (() => 'US');
  /** After the user changes a Contact: tell every view (People goes back to page 1), then answer. */
  const changed = <T>(value: T): T => {
    deps.announceContactsChanged();
    return value;
  };
  /** A typed identity, read in the Mac's region, or a refusal naming why. */
  const typed = (kind: 'email' | 'phone' | 'handle', text: string) => {
    const parsed = parseIdentity(kind, text, region());
    if (!parsed.identity) throw new Error(parsed.error ?? 'invalid-identity');
    return parsed.identity;
  };
  const need = (): Db => {
    const db = deps.db();
    if (!db) throw new Error('DB not open');
    return db;
  };
  /**
   * A decision is committed: answer the window at once and leave the
   * regrouping to the backfill worker (refactoring-roadmap-2026-10 D8). Its
   * completion is announced as a Contacts change, which is what clears the
   * window's pending mark. A pass that fails leaves the work owed: the
   * worker's next Contact projection (every few seconds, forking a new worker
   * if needed) clusters it and announces the change itself.
   */
  const pending = (work: ContactDecisionWork): { pending: true } => {
    void deps.cluster(work).then(
      () => deps.announceContactsChanged(),
      () => undefined,
    );
    return { pending: true };
  };
  /** Commit a decision without holding the window while the worker holds the write lock (writeRetry.ts). */
  const decide = async (record: (db: Db) => ContactDecisionWork): Promise<{ pending: true }> => {
    const db = need();
    return pending(await writeWithoutHolding(db, () => record(db)));
  };
  return {
    listContacts: () => listContacts(need()),
    listContactsPage: (_e, opts) => {
      need();
      return deps.reader().read('listContactsPage', { ...opts, region: region() });
    },
    // The user's decisions: committed here, regrouped in the backfill worker.
    splitContactIdentity: (_e, contactId, identity) =>
      decide((db) => recordContactSplit(db, contactId, identity, now())),
    // Merge with…'s confirmation carries the preview's digest; a stale one is refused in the write (D3, D5).
    mergeContacts: (_e, left, right, digest) => decide((db) => recordContactMerge(db, left, right, digest, now())),
    decideContactNameMatch: async (_e, choice) => {
      const db = need();
      if (!(await writeWithoutHolding(db, () => recordContactNameMatchDecision(db, choice, now()))))
        return { ok: false, reason: 'changed' } as const;
      if (choice.action === 'merge') return { ok: true, ...pending({}) } as const;
      return changed({ ok: true } as const);
    },
    setContactKind: (_e, contactId, kind) =>
      decide((db) => {
        setContactKind(db, contactId, kind, now());
        return {};
      }),
    // Undo names the correction as the page listed it (D3): it must still be one of the corrections the page's
    // Contact lists (followed through a merge), with the same kind, time and rows, and recordContactUndo
    // removes only that version.
    undoContactDecision: (_e, contactId, expected) =>
      decide((db) => {
        // Each row as an unordered pair, so the page's order of the two identities does not matter.
        const rows = (pairs: ContactDecisionVersion['pairs']): string =>
          JSON.stringify(
            pairs
              .map(({ a, b }) =>
                JSON.stringify([JSON.stringify([a.kind, a.value]), JSON.stringify([b.kind, b.value])].sort()),
              )
              .sort(),
          );
        const want = rows(expected.pairs);
        const listed = listContactDecisions(db, resolveContactId(db, contactId)).some(
          (d) => d.decision === expected.decision && d.decidedAt === expected.decidedAt && rows(d.pairs) === want,
        );
        if (!listed) throw new ContactDecisionError('decision-changed');
        return recordContactUndo(db, expected);
      }),
    getContactForSourceCard: (_e, recordId) => getContactForSourceCard(need(), recordId),
    listAppleSourceCards: (_e, cursor, limit, accountId) => listAppleSourceCards(need(), cursor, limit, accountId),
    getAppleSourceCard: (_e, id, accountId) => getAppleSourceCard(need(), id, accountId),
    googleCardAccounts: () => googleCardAccounts(need()),
    listGoogleSourceCards: (_e, accountId, cursor, limit) => listGoogleSourceCards(need(), accountId, cursor, limit),
    getGoogleSourceCard: (_e, accountId, id) => getGoogleSourceCard(need(), accountId, id),
    // add-contact-management.
    previewIdentity: (_e, kind, text) => {
      need();
      return deps.reader().read('previewIdentity', kind, text, region());
    },
    createContact: (_e, input) => {
      const db = need();
      const identities = (input.identities ?? []).map((entry) => ({
        ...typed(entry.kind, entry.value),
        placement: entry.placement,
        knownHolders: entry.knownHolders,
      }));
      return changed({ contactId: createContact(db, { ...input, identities }, now()) });
    },
    updateContactProfile: (_e, contactId, patch) =>
      changed({ contactId: updateContactProfile(need(), contactId, patch, now()) }),
    resetContactDetails: (_e, contactId, expectedRevision) =>
      changed(resetContactDetails(need(), contactId, expectedRevision, now())),
    deleteContact: (_e, contactId, expectedRevision) =>
      changed(deleteContact(need(), contactId, expectedRevision, now())),
    setContactHidden: (_e, contactId, hidden) =>
      changed({ contactId: setContactHidden(need(), contactId, hidden, now()) }),
    attachIdentity: (_e, contactId, kind, text, placement, knownHolders) => {
      const db = need();
      attachIdentity(db, contactId, typed(kind, text), placement, now(), knownHolders);
      return changed({ contactId: resolveContactId(db, contactId) });
    },
    detachIdentity: (_e, contactId, identity) => {
      const db = need();
      detachIdentity(db, contactId, identity, now());
      return changed({ contactId: resolveContactId(db, contactId) });
    },
    setIdentityHolders: (_e, identity, contactIds, label, expectedHolders) => {
      setIdentityHolders(need(), identity, contactIds, label, now(), expectedHolders);
      changed(undefined);
    },
    // add-contact-ask-and-reply D148: the reply box's channel choice. Not a Contact decision, so nothing is announced.
    setContactReplyChannel: async (_e, choice) => {
      const db = need();
      await writeWithoutHolding(db, () => setContactReplyChannel(db, choice, now()));
    },
    clearContactReplyDraft: async (_e, gone) => {
      const db = need();
      await writeWithoutHolding(db, () => clearContactReplyDraft(db, gone));
    },
  } satisfies DomainHandlers;
}
