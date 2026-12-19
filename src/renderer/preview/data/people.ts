/** People: the cast as a Contacts list, plus two local groups. */
import type { PreviewHandlers } from '../bridge.js';
import type { ContactNameMatch } from '../../../shared/web/peopleReview.js';
import type { ContactGroup, PriorityDefaults } from '../../../shared/web/contactManagement.js';
import type { ContactSummary } from '../../../shared/web/types.js';
import { PEOPLE, PEOPLE_LIST } from './cast.js';

const byRecent = (a: ContactSummary, b: ContactSummary): number =>
  (b.lastInteractionAt ?? 0) - (a.lastInteractionAt ?? 0);

function filtered(filter: 'all' | 'people' | 'services' | undefined, query: string | undefined): ContactSummary[] {
  const needle = query?.trim().toLowerCase() ?? '';
  return PEOPLE_LIST.filter((c) => {
    if (filter === 'people' && c.kind === 'service') return false;
    if (filter === 'services' && c.kind !== 'service') return false;
    return needle === '' || c.displayName.toLowerCase().includes(needle);
  }).sort(byRecent);
}

const GROUPS: ContactGroup[] = [
  {
    id: 'preview-group-team',
    name: 'Design team',
    rank: 1,
    level: 'forward',
    memberCount: 3,
    relationships: ['Design lead', 'Engineering manager'],
  },
  {
    id: 'preview-group-family',
    name: 'Family',
    rank: 2,
    level: 'usual',
    memberCount: 1,
    relationships: ['Sister-in-law'],
  },
];
const MEMBERS: Record<string, ContactSummary[]> = {
  'preview-group-team': [PEOPLE.jonas, PEOPLE.maya, PEOPLE.priya],
  'preview-group-family': [PEOPLE.sam],
};
const DEFAULTS: PriorityDefaults = { everyone: 'usual', services: 'quiet', favorites: 'forward', unknown: 'quiet' };
const grouped = new Set(Object.values(MEMBERS).flatMap((members) => members.map((m) => m.id)));
const ungrouped = PEOPLE_LIST.filter((c) => !grouped.has(c.id));

const LEVELS = { forward: 'always', usual: 'priorities', quiet: 'never' } as const;
const PREVIEW_AT = Date.now();
const REVIEW_SENDER = {
  kind: 'new-sender' as const,
  contactId: 'preview-contact-unknown',
  identity: { kind: 'phone' as const, value: '+14155550142' },
  identifier: '(415) 555-0142',
  suggestion: null,
  revision: 'preview',
  messageCount: 1,
  latest: {
    recordId: 'preview-imessage-sam',
    source: 'imessage' as const,
    accountId: 'preview-imessage',
    at: PREVIEW_AT - 3_600_000,
    snippet: 'Hi, this is Dana from the school office. Can you call me back today?',
  },
  decided: false,
};

export const REVIEW_NAME_MATCH: ContactNameMatch = {
  kind: 'name-match',
  contactId: PEOPLE.maya.id,
  revision: 'preview-match',
  candidates: [
    {
      contactId: PEOPLE.maya.id,
      displayName: 'Maya Chen',
      identifier: 'maya@studio.example',
      source: 'Google Contacts',
      reason: 'Name on card',
      itemCount: 86,
    },
    {
      contactId: 'maya-lin',
      displayName: 'Maya Lin Chen',
      identifier: 'maya@design.example',
      source: 'Apple Contacts',
      reason: 'Middle name',
      itemCount: 18,
    },
    {
      contactId: 'maya-chen',
      displayName: 'Chen, Maya',
      identifier: 'maya@harbor.example',
      source: 'Google Contacts',
      reason: 'Reversed order',
      itemCount: 7,
    },
    {
      contactId: 'maya-home',
      displayName: 'Máya Chen',
      identifier: '+1 202 555 0148',
      source: 'Apple Contacts',
      reason: 'Same normalized name',
      itemCount: 3,
    },
  ],
};

export const peopleHandlers: PreviewHandlers = {
  peopleReviewCounts: () => ({ newSenders: 1, samePerson: 1, suggestedGroups: 0, total: 2, incomplete: false }),
  listPeopleReview: ({ section }) => ({
    items: section === 'new-senders' ? [REVIEW_SENDER] : section === 'same-person' ? [REVIEW_NAME_MATCH] : [],
    nextCursor: null,
  }),
  peopleReviewItem: (ref) =>
    ref.kind === 'name-match'
      ? REVIEW_NAME_MATCH.candidates.some((c) => c.contactId === ref.id)
        ? REVIEW_NAME_MATCH
        : null
      : REVIEW_SENDER,
  listContactGroupSuggestions: () => ({ items: [], nextCursor: null }),
  getContactGroupSuggestionStatus: () => ({
    enabled: false,
    backend: 'anthropic',
    modelId: 'preview',
    readiness: 'off',
    run: 'idle',
    failure: null,
    paused: false,
    lastRunAt: null,
    nextRunAt: null,
    coverage: null,
  }),
  attentionGroups: () => ({
    view: {
      groups: GROUPS,
      nextCursor: null,
      defaults: DEFAULTS,
      ungrouped: { people: ungrouped.length, services: 0 },
    },
    nextCursor: null,
    levelTotals: { always: 3, priorities: Math.max(0, PEOPLE_LIST.length - 4), never: 1 },
    rows: [
      { id: 'favorites', name: 'Favorites', level: 'always', count: 1, exceptions: 0 },
      ...GROUPS.map((group) => ({
        id: group.id,
        name: group.name,
        level: LEVELS[group.level],
        count: group.memberCount,
        exceptions: 0,
        origin: 'local' as const,
      })),
      { id: 'services', name: 'Services', level: 'never', count: 0, exceptions: 0 },
      { id: 'everyone', name: 'Everyone else', level: 'priorities', count: ungrouped.length, exceptions: 0 },
      { id: 'unknown', name: 'Unknown', level: 'never', count: 1, exceptions: 0 },
    ],
  }),
  attentionPolicy: () => ({
    revision: 1,
    messages: [
      { type: 'direct', level: 'always', overrides: {} },
      { type: 'mentions', level: 'always', overrides: {} },
      { type: 'replies', level: 'priorities', overrides: {} },
      { type: 'group', level: 'priorities', overrides: {} },
      { type: 'cc', level: 'never', overrides: {} },
      { type: 'broadcasts', level: 'never', overrides: { slack: 'priorities' } },
    ],
  }),
  attentionPreview: () => ({
    windowStart: PREVIEW_AT - 7 * 24 * 60 * 60 * 1000,
    counts: { attention: 1, 'caught-up': 0, muted: 1 },
    buckets: [
      ['preview-gmail-roadmap', 'attention'],
      ['preview-imessage-sam', 'muted'],
    ],
    capped: false,
    items: [
      {
        id: 'preview-gmail-roadmap',
        source: 'gmail',
        accountId: 'preview-gmail',
        senderName: PEOPLE.maya.displayName,
        snippet: 'Roadmap review moves to 3 pm.',
        at: PREVIEW_AT - 1_800_000,
        bucket: 'attention',
      },
      {
        id: 'preview-imessage-sam',
        source: 'imessage',
        accountId: 'preview-imessage',
        senderName: '(415) 555-0142',
        snippet: 'Can you call me back today?',
        at: PREVIEW_AT - 3_600_000,
        bucket: 'muted',
      },
    ],
    nextCursor: null,
  }),
  contactAttentionSources: (contactId) => ({
    contactId,
    level: 'priorities',
    afterReset: 'priorities',
    rows: [{ source: { kind: 'everyone' }, level: 'priorities', decides: true }],
    rule: null,
  }),
  // The Inbox People filter lists favorite Contacts.
  listPeopleFavoritesPage: () => ({
    items: [{ ...PEOPLE.maya, favoriteOrigins: [{ kind: 'brief' }] }],
    total: 1,
    nextCursor: null,
    incompleteSources: [],
  }),
  listContactGroups: () => ({
    groups: GROUPS,
    nextCursor: null,
    defaults: DEFAULTS,
    ungrouped: {
      people: ungrouped.filter((c) => c.kind !== 'service').length,
      services: ungrouped.filter((c) => c.kind === 'service').length,
    },
  }),
  listContactsPage: ({ filter, query, counts }) => {
    const items = filtered(filter, query);
    const known = PEOPLE_LIST.filter((c) => c.status === 'known').length;
    return {
      items,
      nextCursor: null,
      total: items.length,
      ...(counts !== false && {
        counts: {
          all: PEOPLE_LIST.length,
          people: PEOPLE_LIST.filter((c) => c.kind !== 'service').length,
          services: PEOPLE_LIST.filter((c) => c.kind === 'service').length,
        },
        statusCounts: { all: PEOPLE_LIST.length, known, unknown: PEOPLE_LIST.length - known },
      }),
    };
  },
};
