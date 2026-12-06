import type { GroupSuggestionDetail } from '../../../shared/web/contactGroupSuggestions';
const member = (id: string, name: string, origin: 'suggested' | 'added' = 'suggested') => ({
  contactId: id,
  displayName: name,
  status: 'known' as const,
  origin,
  available: true,
});

export function exampleGroupSuggestion(): GroupSuggestionDetail {
  return {
    id: 'preview-suggested-group',
    name: 'Launch planning',
    memberCount: 5,
    state: 'pending',
    reason: 'They plan the launch together.',
    evidenceAvailable: true,
    previousInstructions: false,
    revision: 1,
    createdAt: 1,
    evidence: [
      {
        recordId: 'gmail:1',
        source: 'gmail',
        accountLabel: 'me@example.test',
        date: 1_700_000_000_000,
        title: 'Launch',
        available: true,
      },
    ],
    coverage: {
      windowDays: 90,
      windowFrom: 0,
      windowTo: 1,
      eligibleConversations: 80,
      selectedConversations: 50,
      selectedRecords: 200,
      omittedRecords: 30,
      truncatedRecords: 4,
      textCodePoints: 60_000,
      textLimited: false,
      candidateContacts: 50,
      omittedCandidates: 3,
      importingAccounts: 0,
      partial: true,
    },
    draft: {
      name: 'Launch planning',
      level: 'usual',
      revision: 1,
      members: [member('a', 'Ana'), member('b', 'Bo'), member('c', 'Cy'), member('d', 'Dee'), member('j', 'Jonas')],
    },
    contactsRevision: 'rev-1',
    acceptedGroupId: null,
  };
}
