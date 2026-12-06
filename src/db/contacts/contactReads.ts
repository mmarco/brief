/**
 * People's reader reads (src/db/readerReads.ts): the People pages, groups, the
 * Identities page, a Contact's detail, composition and history.
 */
import type { Db } from '../index';
import { count, page, type ReaderReads } from '../readerReads';
import { getContact, listContactsPage, listPeopleFavoritesPage } from './contacts';
import { contactAttentionSources, listGroups } from './contactGroups';
import { listPeopleReview, peopleReviewCounts, peopleReviewItem } from './peopleReview';
import { listIdentitiesPage, previewIdentity } from './contactShares';
import { getContactComposition } from './contactComposition';
import { contactInteractionText, contactSourceCounts } from './contactRelations';
import { readContactTimeline } from './contactTimelineRead';
import { listContactUpcomingEvents } from './contactUpcomingEvents';
import { contactEmailThread, inspectContactEmail, readContactEmailHistory } from './contactEmailThread';
import { readContactSlackThread } from './contactSlackThread';
import { contactNameSuggestions, contactNameSuggestionEvidence } from './contactNameSuggestions';
import { contactNameReviewRevision, previewContactNameLink } from './contactNameReviews';
import { previewContactMerge } from './contactDecisions';
import { contactReplyChannels } from './contactReplyChannels';
import { contactAskChats } from '../ask/chatContactLinks';
import { emailRecipientSuggestions } from './emailRecipientSuggestions';
import { contactGroupSuggestionInput } from './contactGroupSuggestionInput';
import {
  getContactGroupSuggestion,
  listContactGroupSuggestions,
  searchGroupMemberCandidates,
} from './contactGroupSuggestions';

export const contactReads = {
  listContactsPage: page((db: Db, opts: Parameters<typeof listContactsPage>[1]) => listContactsPage(db, opts)),
  // restructure-people-three-tabs: the source chain behind one level, and the People › Review queue. The reader
  // supplies the clock; the window never comes from the renderer.
  contactAttentionSources: page((db: Db, contactId: string) => contactAttentionSources(db, contactId)),
  peopleReviewCounts: count((db: Db, opts?: { now?: number }) => peopleReviewCounts(db, opts?.now ?? Date.now())),
  listPeopleReview: page((db: Db, opts: Omit<Parameters<typeof listPeopleReview>[1], 'now'> & { now?: number }) =>
    listPeopleReview(db, { ...opts, now: opts.now ?? Date.now() }),
  ),
  peopleReviewItem: page((db: Db, ref: Parameters<typeof peopleReviewItem>[1], now?: number) =>
    peopleReviewItem(db, ref, now ?? Date.now()),
  ),
  // add-contact-management: People by group, the groups, the Identities page and what a typed identity reaches.
  listContactGroups: page((db: Db, opts?: Parameters<typeof listGroups>[1]) => listGroups(db, opts)),
  // refresh-people-and-suggest-groups D2: People › Favorites and the Groups pinned into it.
  listPeopleFavoritesPage: page((db: Db, opts?: Parameters<typeof listPeopleFavoritesPage>[1]) =>
    listPeopleFavoritesPage(db, opts),
  ),
  listIdentitiesPage: page((db: Db, opts: Parameters<typeof listIdentitiesPage>[1]) => listIdentitiesPage(db, opts)),
  previewIdentity: page((db: Db, kind: 'email' | 'phone' | 'handle', text: string, region: string) =>
    previewIdentity(db, kind, text, region),
  ),
  contactNameSuggestions: page((db: Db, id: string) => contactNameSuggestions(db, id)),
  contactNameSuggestionEvidence: page((db: Db, id: string, suggestionId: string, limit?: number) =>
    contactNameSuggestionEvidence(db, id, suggestionId, limit),
  ),
  contactNameReviewRevision: page((db: Db, id: string, identity: Parameters<typeof contactNameReviewRevision>[2]) =>
    contactNameReviewRevision(db, id, identity),
  ),
  previewContactNameLink: page(
    (db: Db, fromId: string, targetId: string, identity: Parameters<typeof previewContactNameLink>[3]) =>
      previewContactNameLink(db, fromId, targetId, identity),
  ),
  // complete-uat-ws04-contacts-groups D5: Merge with…'s confirmation and the digest its write checks.
  previewContactMerge: page((db: Db, left: string, right: string) => previewContactMerge(db, left, right)),
  getContact: page((db: Db, id: string) => getContact(db, id)),
  getContactComposition: page((db: Db, id: string) => getContactComposition(db, id)),
  listContactInteractions: page(readContactTimeline),
  listContactUpcomingEvents: page((db: Db, id: string, opts: Parameters<typeof listContactUpcomingEvents>[2]) =>
    listContactUpcomingEvents(db, id, opts),
  ),
  contactSourceCounts: count((db: Db, id: string, scope?: Parameters<typeof contactSourceCounts>[2]) =>
    contactSourceCounts(db, id, scope),
  ),
  contactInteractionText: page(
    (db: Db, id: string, recordId: string, scope?: Parameters<typeof contactInteractionText>[3]) =>
      contactInteractionText(db, id, recordId, scope),
  ),
  // native-email-rendering D11: the Contact page's email pane, under the Contact's history.
  contactEmailThread: page(contactEmailThread),
  readContactEmailHistory: page(readContactEmailHistory),
  inspectContactEmail: page(inspectContactEmail),
  readContactSlackThread: page(readContactSlackThread),
  // add-contact-ask-and-reply D146, D148: the Contact page's Ask pane and reply box.
  contactReplyChannels: page((db: Db, id: string) => contactReplyChannels(db, id)),
  contactAskChats: page((db: Db, id: string) => contactAskChats(db, id)),
  // refresh-people-and-suggest-groups D4: the bounded evidence of one Group suggestion run. Background lane only,
  // and a `count`, so a window's pages always go first.
  contactGroupSuggestionInput: count((db: Db, opts?: Parameters<typeof contactGroupSuggestionInput>[1]) =>
    contactGroupSuggestionInput(db, opts),
  ),
  // refresh-people-and-suggest-groups D10: Group suggestion review reads (foreground).
  listContactGroupSuggestions: page((db: Db, opts: Parameters<typeof listContactGroupSuggestions>[1]) =>
    listContactGroupSuggestions(db, opts),
  ),
  getContactGroupSuggestion: page((db: Db, opts: Parameters<typeof getContactGroupSuggestion>[1]) =>
    getContactGroupSuggestion(db, opts),
  ),
  searchGroupMemberCandidates: page((db: Db, opts: Parameters<typeof searchGroupMemberCandidates>[1]) =>
    searchGroupMemberCandidates(db, opts),
  ),
  // edit-email-recipients D5: a mail composer's recipient suggestions.
  emailRecipientSuggestions: page(emailRecipientSuggestions),
} satisfies ReaderReads;
