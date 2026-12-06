/** Local name choices; reads use ReaderPort and writes release main's write lock between retries. */
import type { Db } from '../../db/index';
import type { ContactDecisionWork } from '../../db/contacts/contactDecisions';
import {
  approveContactName,
  confirmContactNameLink,
  dismissContactNameSuggestion,
  undoContactNameReview,
} from '../../db/contacts/contactNameReviews';
import { writeWithoutHolding } from '../../db/writeRetry';
import type { ReaderPort } from '../workers/reader-protocol';
import type { DomainHandlers } from './registry';

export type ContactNameReviewsRequest = keyof ReturnType<typeof createContactNameReviewsIpc>;

export interface ContactNameReviewsIpcDeps {
  db: () => Db | null | undefined;
  reader: () => ReaderPort;
  announceContactsChanged: () => void;
  cluster: (work: ContactDecisionWork) => Promise<unknown>;
  now?: () => number;
}

export function createContactNameReviewsIpc(deps: ContactNameReviewsIpcDeps) {
  const now = deps.now ?? Date.now;
  const need = (): Db => {
    const db = deps.db();
    if (!db) throw new Error('DB not open');
    return db;
  };
  const write = async <T>(action: (db: Db) => T): Promise<T> => {
    const db = need();
    const result = await writeWithoutHolding(db, () => action(db));
    deps.announceContactsChanged();
    return result;
  };
  return {
    approveContactName: (_e, input) => write((db) => approveContactName(db, input, now())),
    dismissContactNameSuggestion: (_e, contactId, suggestionId, expectedRevision) =>
      write((db) => dismissContactNameSuggestion(db, contactId, suggestionId, expectedRevision, now())),
    undoContactNameReview: (_e, receiptId) => write((db) => undoContactNameReview(db, receiptId, now())),
    confirmContactNameLink: async (_e, preview, acceptTargetPolicy) => {
      const result = await write((db) => confirmContactNameLink(db, preview, now(), acceptTargetPolicy));
      void deps.cluster({}).then(
        () => deps.announceContactsChanged(),
        () => undefined,
      );
      return result;
    },
  } satisfies DomainHandlers;
}
