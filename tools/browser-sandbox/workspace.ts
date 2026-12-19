import type { SourceKind } from '../../src/source/kinds';
import type { ContactGroup } from '../../src/shared/web/contactManagement';
import type { InboxConversationRow } from '../../src/shared/web/inboxConversations';
import type { InspectionItem, InspectionSource, RowPerson } from '../../src/shared/web/sourceInspection';
import type { ContactSummary } from '../../src/shared/web/types';

/** One fixed fictional day makes relative dates agree across all sandbox views. */
export const SANDBOX_NOW = Date.parse('2026-12-05T14:00:00Z');
const HOUR = 3_600_000;

export interface SandboxAccount {
  id: string;
  source: SourceKind;
  label: string;
  kind: 'work' | 'personal';
  address?: string;
}

export interface SandboxWorkspace {
  now: number;
  accounts: SandboxAccount[];
  contacts: ContactSummary[];
  groups: ContactGroup[];
  records: InspectionItem[];
  conversations: InboxConversationRow[];
  /** Full fictional text behind each row and each Ask citation. */
  bodies: Record<string, string>;
  /** Every Contact participating in a record, including calendar attendees. */
  recordContacts: Record<string, string[]>;
  /** Stable native identities for the 2 contact-card sources. */
  sourceCards: Array<{
    id: string;
    source: 'apple-contacts' | 'google-contacts';
    accountId: string;
    contactId: string;
  }>;
  recordConversationKeys: Record<string, string>;
  conversationMessages: Record<string, string[]>;
  threadParentIds: Record<string, string>;
  /** A chat conversation's kind where its source names one (Teams: direct, group or channel), by conversation key. */
  conversationKinds: Record<string, 'direct' | 'group' | 'channel'>;
  /** Records that mention the user (a Teams @mention). */
  mentionsSelf: string[];
  media: Record<string, Array<{ id: string; filename: string; mimeType: string; dataUrl: string }>>;
}

function contact(id: string, name: string, relationship: string, extra: Partial<ContactSummary> = {}): ContactSummary {
  return {
    id: `sandbox-contact-${id}`,
    displayName: name,
    avatarUri: null,
    lastInteractionAt: SANDBOX_NOW - HOUR,
    contentCount: 0,
    kind: 'person',
    nameKnown: true,
    status: 'known',
    identityCount: 3,
    relationship,
    favorite: false,
    ...extra,
  };
}

const PEOPLE = {
  anna: contact('anna', 'Anna Lopez', 'Product lead', { favorite: true }),
  dev: contact('dev', 'Dev Shah', 'Engineering lead', { favorite: true }),
  mia: contact('mia', 'Mia Park', 'Growth lead'),
  leila: contact('leila', 'Leila Hassan', 'Customer success lead'),
  theo: contact('theo', 'Theo Martin', 'On-call engineer'),
  sam: contact('sam', 'Sam Rivera', 'Friend'),
  eli: contact('eli', 'Eli Wu', 'Designer'),
  nora: contact('nora', 'Nora Bell', 'Finance partner'),
  unknown: contact('unknown', '+1 415 555 0142', '', { status: 'unknown', nameKnown: false, identityCount: 1 }),
  mia_new: contact('mia-new', '+1 415 555 0144', '', { status: 'unknown', nameKnown: false, identityCount: 1 }),
  service: contact('service', 'Harbor Billing', '', { kind: 'service', identityCount: 1 }),
} satisfies Record<string, ContactSummary>;

const PHONES: Record<string, string> = {
  anna: '+14155550110',
  dev: '+14155550111',
  mia: '+14155550112',
  leila: '+14155550113',
  theo: '+14155550114',
  sam: '+14155550118',
  eli: '+14155550119',
  nora: '+14155550120',
  unknown: '+14155550142',
  service: '+14155550121',
  'mia-new': '+14155550144',
};

export function phoneForContact(contactId: string): string {
  return PHONES[contactId.replace(/^sandbox-contact-/, '')] ?? '+14155550199';
}

/** A Teams member is a Contact through the member's verified work email, so Teams uses the mail identity. */
export function identityForContact(contactId: string, source: InspectionSource): string {
  const handle = contactId.replace(/^sandbox-contact-/, '');
  if (source === 'imessage' || source === 'whatsapp') return phoneForContact(contactId);
  if (source === 'slack') return `@${handle}`;
  return `${handle}@lumen.example`;
}

const ACCOUNTS: SandboxAccount[] = [
  {
    id: 'sandbox-gmail-work',
    source: 'gmail',
    label: 'alex@lumen.example',
    kind: 'work',
    address: 'alex@lumen.example',
  },
  {
    id: 'sandbox-gmail-personal',
    source: 'gmail',
    label: 'alex@personal.example',
    kind: 'personal',
    address: 'alex@personal.example',
  },
  { id: 'sandbox-apple-mail', source: 'apple-mail', label: 'Lumen Mail', kind: 'work', address: 'alex@lumen.example' },
  {
    id: 'sandbox-outlook',
    source: 'outlook-mail',
    label: 'Partner Outlook',
    kind: 'work',
    address: 'alex@partner.example',
  },
  { id: 'sandbox-slack-work', source: 'slack', label: 'Lumen workspace', kind: 'work' },
  { id: 'sandbox-slack-community', source: 'slack', label: 'Design community', kind: 'personal' },
  { id: 'sandbox-teams-work', source: 'teams', label: 'Lumen Teams', kind: 'work', address: 'alex@lumen.example' },
  { id: 'sandbox-imessage', source: 'imessage', label: 'Messages', kind: 'personal' },
  { id: 'sandbox-whatsapp', source: 'whatsapp', label: 'WhatsApp', kind: 'personal' },
  { id: 'sandbox-google-calendar', source: 'google-calendar', label: 'Lumen calendar', kind: 'work' },
  { id: 'sandbox-apple-calendar', source: 'apple-calendar', label: 'Personal calendar', kind: 'personal' },
  { id: 'sandbox-apple-notes', source: 'apple-notes', label: 'Notes', kind: 'personal' },
  { id: 'sandbox-obsidian', source: 'obsidian', label: 'Product vault', kind: 'work' },
  { id: 'sandbox-google-drive', source: 'google-drive', label: 'Lumen Drive', kind: 'work' },
  { id: 'sandbox-google-contacts', source: 'google-contacts', label: 'Lumen Contacts', kind: 'work' },
  { id: 'sandbox-apple-contacts', source: 'apple-contacts', label: 'iCloud Contacts', kind: 'personal' },
];

interface Seed {
  id: string;
  source: InspectionSource;
  accountId: string;
  title: string | null;
  body: string;
  ageHours: number;
  people?: Array<keyof typeof PEOPLE>;
  conversationId?: string;
  unread?: boolean;
  direction?: 'incoming' | 'outgoing';
  label?: string;
  context?: InspectionItem['context'];
  eventHours?: number;
  /** A chat conversation's kind where the source names one (Teams). */
  chatKind?: 'direct' | 'group' | 'channel';
  /** The seed this message replies to in a channel thread. */
  replyTo?: string;
  /** The message mentions the user. */
  mentionsSelf?: true;
}

const SEEDS: Seed[] = [
  {
    id: 'pricing-anna-email',
    source: 'gmail',
    accountId: 'sandbox-gmail-work',
    title: 'Q3 pricing tiers: offsite decision',
    body: 'Anna: For the Q3 offsite, I recommend Free, Team at $18 per seat, and Business at $32. We agreed to hold Enterprise for sales. Bring the onboarding conversion and expansion numbers before we sign off.',
    ageHours: 2,
    people: ['anna', 'mia'],
    conversationId: 'pricing-anna',
    unread: true,
  },
  {
    id: 'pricing-anna-reply',
    source: 'gmail',
    accountId: 'sandbox-gmail-work',
    title: 'Re: Q3 pricing tiers: offsite decision',
    body: 'Alex: I will bring the November onboarding conversion and discovery interviews to the offsite. Let us confirm the paid tiers there.',
    ageHours: 1.8,
    people: ['anna', 'mia'],
    conversationId: 'pricing-anna',
    direction: 'outgoing',
  },
  {
    id: 'pricing-slack-question',
    source: 'slack',
    accountId: 'sandbox-slack-work',
    title: '#q3-pricing',
    label: '#q3-pricing',
    body: 'Mia: Do the interviews and November onboarding conversion support the Team tier for the Q3 offsite?',
    ageHours: 2.2,
    people: ['mia', 'anna'],
    conversationId: 'CQ3PRICING',
  },
  {
    id: 'pricing-anna-slack',
    source: 'slack',
    accountId: 'sandbox-slack-work',
    title: '#q3-pricing',
    label: '#q3-pricing',
    body: 'Anna: Paid tier decision for Q3 is Team $18 and Business $32, with a Free entry tier. The offsite group wants the discovery interviews and onboarding conversion cut before Friday.',
    ageHours: 1,
    people: ['anna', 'mia'],
    conversationId: 'CQ3PRICING',
    unread: true,
  },
  {
    id: 'pricing-drive',
    source: 'google-drive',
    accountId: 'sandbox-google-drive',
    title: 'Q3 pricing decision brief',
    body: 'Decision brief: Free, Team $18 per seat, Business $32 per seat. Enterprise remains sales-led. Discovery: 11 of 15 interviewees requested a paid team tier. Onboarding conversion was 28% in November, versus 22% in October.',
    ageHours: 7,
    people: ['anna', 'mia'],
  },
  {
    id: 'anna-slack-dm',
    source: 'slack',
    accountId: 'sandbox-slack-work',
    title: null,
    label: 'Anna Lopez',
    body: 'Anna: Can you send me the onboarding conversion cut before the Q3 pricing offsite? I will use it to settle the paid tiers.',
    ageHours: 0.4,
    people: ['anna'],
    conversationId: 'DANNALOPEZ',
    unread: true,
  },
  {
    id: 'pricing-obsidian',
    source: 'obsidian',
    accountId: 'sandbox-obsidian',
    title: 'Q3 pricing discovery',
    body: 'Discovery notes: 11 of 15 interviewees asked for a team tier. Price sensitivity clusters near $18 per seat. Review the offsite decision with Anna and Mia.',
    ageHours: 28,
    people: ['anna', 'mia'],
  },
  {
    id: 'offsite-event',
    source: 'google-calendar',
    accountId: 'sandbox-google-calendar',
    title: 'Q3 pricing offsite',
    body: 'Q3 pricing offsite with Anna, Mia and Dev. Agenda: decide paid tiers after reviewing discovery and onboarding metrics.',
    ageHours: -25,
    eventHours: 2,
    people: ['anna', 'mia', 'dev'],
    label: 'Work',
  },
  {
    id: 'offsite-apple-mail',
    source: 'apple-mail',
    accountId: 'sandbox-apple-mail',
    title: 'Offsite agenda and room',
    body: 'Anna: The Q3 pricing offsite begins at 10:00. We will decide the paid tiers after reviewing customer discovery and onboarding conversion. The room is booked.',
    ageHours: 18,
    people: ['anna'],
    conversationId: 'offsite-agenda',
  },
  {
    id: 'migration-slack-question',
    source: 'slack',
    accountId: 'sandbox-slack-work',
    title: '#launch-rollout',
    label: '#launch-rollout',
    body: 'Theo: Can we start the on-call rollout before migration retry tooling is ready?',
    ageHours: 3.3,
    people: ['theo', 'dev'],
    conversationId: 'CLAUNCHROLLOUT',
  },
  {
    id: 'migration-slack',
    source: 'slack',
    accountId: 'sandbox-slack-work',
    title: '#launch-rollout',
    label: '#launch-rollout',
    body: 'Dev: Migration tooling misses the launch cut. Pause the on-call rollout until the retry dashboard and rollback drill are ready. Theo owns the drill; I will update the launch checklist.',
    ageHours: 3,
    people: ['dev', 'theo'],
    conversationId: 'CLAUNCHROLLOUT',
    unread: true,
  },
  {
    id: 'migration-email',
    source: 'gmail',
    accountId: 'sandbox-gmail-work',
    title: 'Migration tooling launch cut',
    body: 'Dev: The migration tooling is not ready for the launch cut. We need the retry dashboard and rollback drill first. Please pause the on-call rollout. Theo will run the drill on Monday.',
    ageHours: 6,
    people: ['dev', 'theo'],
    conversationId: 'migration-cut',
  },
  {
    id: 'migration-note',
    source: 'apple-notes',
    accountId: 'sandbox-apple-notes',
    title: 'Launch checklist',
    body: 'Migration tooling: retry dashboard missing. On-call rollout paused. Theo owns rollback drill Monday. Dev updates launch checklist.',
    ageHours: 4,
    people: ['dev', 'theo'],
  },
  {
    id: 'migration-event',
    source: 'google-calendar',
    accountId: 'sandbox-google-calendar',
    title: 'Rollback drill',
    body: 'Theo and Dev review the migration rollback drill and the retry dashboard before the on-call rollout resumes.',
    ageHours: -50,
    eventHours: 1,
    people: ['dev', 'theo'],
    label: 'Work',
  },
  {
    id: 'refund-outlook',
    source: 'outlook-mail',
    accountId: 'sandbox-outlook',
    title: 'Legacy refund window and renewal',
    body: 'Leila: The customer keeps the 30-day legacy refund window through renewal. Mia owns GTM language and I own the customer reply. Do not change the renewal quote until Finance confirms.',
    ageHours: 5,
    people: ['leila', 'mia', 'nora'],
    conversationId: 'refund-renewal',
    unread: true,
  },
  {
    id: 'refund-slack',
    source: 'slack',
    accountId: 'sandbox-slack-work',
    title: '#customer-renewals',
    label: '#customer-renewals',
    body: 'Mia: I own GTM wording for the legacy refund window. Leila owns the customer renewal response. We will keep the 30-day window in the current quote.',
    ageHours: 4,
    people: ['mia', 'leila'],
    conversationId: 'CCUSTOMERRENEWALS',
  },
  {
    id: 'refund-gmail',
    source: 'gmail',
    accountId: 'sandbox-gmail-work',
    title: 'Renewal quote follow-up',
    body: 'Nora: Finance confirmed the 30-day legacy refund window for this renewal. Leila can send the customer reply; Mia can publish the GTM language.',
    ageHours: 1.5,
    people: ['nora', 'leila', 'mia'],
    conversationId: 'renewal-quote',
  },
  {
    id: 'onboarding-metrics',
    source: 'google-drive',
    accountId: 'sandbox-google-drive',
    title: 'November onboarding metrics',
    body: 'Activation 61%. Onboarding conversion rose to 28% from 22% in October. Team invitations remain the main drop-off. Mia will use these figures in the Q3 pricing offsite.',
    ageHours: 10,
    people: ['mia', 'anna'],
  },
  {
    id: 'discovery-email',
    source: 'gmail',
    accountId: 'sandbox-gmail-work',
    title: 'Discovery interviews synthesis',
    body: 'Mia: We interviewed 15 customers. Eleven asked for a paid team tier and eight requested clearer seat limits. I will bring the notes to Anna at the Q3 offsite.',
    ageHours: 30,
    people: ['mia', 'anna'],
    conversationId: 'discovery',
  },
  {
    id: 'design-community',
    source: 'slack',
    accountId: 'sandbox-slack-community',
    title: '#product-design',
    label: '#product-design',
    body: 'Eli: Here is a useful pattern for explaining tier limits during onboarding. We can discuss it at the community critique.',
    ageHours: 13,
    people: ['eli'],
    conversationId: 'CPRODUCTDESIGN',
  },
  {
    id: 'weekend-imessage',
    source: 'imessage',
    accountId: 'sandbox-imessage',
    title: null,
    label: 'Sam Rivera',
    body: 'Sam: Are we still meeting Sunday for the listening session? I can bring speakers.',
    ageHours: 2.5,
    people: ['sam'],
    conversationId: 'sam-weekend',
    context: 'personal',
    unread: true,
  },
  {
    id: 'weekend-whatsapp',
    source: 'whatsapp',
    accountId: 'sandbox-whatsapp',
    title: null,
    label: 'Sam Rivera',
    body: 'Alex: Sunday works. Bring speakers and I will bring the playlist.',
    ageHours: 2,
    people: ['sam'],
    conversationId: 'sam-whatsapp',
    context: 'personal',
    direction: 'outgoing',
  },
  {
    id: 'weekend-event',
    source: 'apple-calendar',
    accountId: 'sandbox-apple-calendar',
    title: 'Listening session',
    body: 'Listening session with Sam. Bring the playlist and speakers.',
    ageHours: -29,
    eventHours: 2,
    people: ['sam'],
    label: 'Personal',
    context: 'personal',
  },
  {
    id: 'groceries-note',
    source: 'apple-notes',
    accountId: 'sandbox-apple-notes',
    title: 'Weekend list',
    body: 'Coffee, oat milk, cables, and batteries for the listening session.',
    ageHours: 8,
    people: ['sam'],
    context: 'personal',
  },
  {
    id: 'friend-gmail',
    source: 'gmail',
    accountId: 'sandbox-gmail-personal',
    title: 'Saturday dinner',
    body: 'Sam: Dinner on Saturday at 7? We can talk about the listening session.',
    ageHours: 14,
    people: ['sam'],
    conversationId: 'saturday-dinner',
    context: 'personal',
  },
  {
    id: 'unknown-imessage',
    source: 'imessage',
    accountId: 'sandbox-imessage',
    title: null,
    label: '+1 415 555 0142',
    body: 'Hi, this is Jordan Lee. I am outside with your parcel.',
    ageHours: 3,
    people: ['unknown'],
    conversationId: 'courier',
    context: 'personal',
    unread: true,
  },
  {
    id: 'mia-new-number-imessage',
    source: 'imessage',
    accountId: 'sandbox-imessage',
    title: null,
    label: '+1 415 555 0144',
    body: 'Hi Alex, Mia Park here on my new number. I can bring the onboarding conversion figures to the Q3 pricing offsite.',
    ageHours: 2.8,
    people: ['mia_new'],
    conversationId: 'mia-new-number',
    unread: true,
  },
  {
    id: 'billing-outlook',
    source: 'outlook-mail',
    accountId: 'sandbox-outlook',
    title: 'Invoice receipt',
    body: 'Harbor Billing: Your invoice receipt is ready for review.',
    ageHours: 40,
    people: ['service'],
    conversationId: 'billing',
  },
  // Microsoft Teams: a direct chat with Anna, the launch group chat that mentions Alex, and a channel thread.
  {
    id: 'teams-anna-chat',
    source: 'teams',
    accountId: 'sandbox-teams-work',
    title: null,
    label: 'Anna Lopez',
    body: 'Anna: Can you share the seat-limit copy for the Team tier before the Q3 pricing offsite?',
    ageHours: 1.2,
    people: ['anna'],
    conversationId: '19:anna-alex@unq.gbl.spaces',
    chatKind: 'direct',
    unread: true,
  },
  {
    id: 'teams-anna-chat-reply',
    source: 'teams',
    accountId: 'sandbox-teams-work',
    title: null,
    label: 'Anna Lopez',
    body: 'Alex: Yes. I will send the seat-limit copy with the onboarding conversion cut this afternoon.',
    ageHours: 1.1,
    people: ['anna'],
    conversationId: '19:anna-alex@unq.gbl.spaces',
    chatKind: 'direct',
    direction: 'outgoing',
  },
  {
    id: 'teams-launch-mention',
    source: 'teams',
    accountId: 'sandbox-teams-work',
    title: 'Launch crew',
    label: 'Launch crew',
    body: 'Dev: @Alex Rivera can you confirm the rollback drill time before I update the launch checklist?',
    ageHours: 2.6,
    people: ['dev', 'theo'],
    conversationId: '19:launch-crew@thread.v2',
    chatKind: 'group',
    unread: true,
    mentionsSelf: true,
  },
  {
    id: 'teams-rollout-post',
    source: 'teams',
    accountId: 'sandbox-teams-work',
    title: 'Launch › Rollout',
    label: 'Launch › Rollout',
    body: 'Theo: The rollback drill is Monday at 10:00. Reply in this thread with any blockers for the on-call rollout.',
    ageHours: 3.5,
    people: ['theo', 'dev'],
    conversationId: '19:launch-rollout@thread.tacv2',
    chatKind: 'channel',
  },
  {
    id: 'teams-rollout-reply',
    source: 'teams',
    accountId: 'sandbox-teams-work',
    title: 'Launch › Rollout',
    label: 'Launch › Rollout',
    body: 'Alex: No blockers from product. I will hold the rollout note until the drill is done.',
    ageHours: 3.2,
    people: ['theo'],
    conversationId: '19:launch-rollout@thread.tacv2',
    chatKind: 'channel',
    direction: 'outgoing',
    replyTo: 'teams-rollout-post',
  },
];

function rowPerson(person: ContactSummary, source: InspectionSource, direction: Seed['direction']): RowPerson {
  return {
    kind: 'person',
    name: person.displayName,
    to: direction === 'outgoing',
    more: 0,
    contact: { id: person.id, name: person.displayName, verified: person.status === 'known', avatarUri: null },
    identity: identityForContact(person.id, source),
  };
}

function recordOf(seed: Seed): InspectionItem {
  const first = seed.people?.[0] ? PEOPLE[seed.people[0]] : undefined;
  const timestamp = SANDBOX_NOW - seed.ageHours * HOUR;
  const when =
    seed.eventHours === undefined
      ? undefined
      : {
          allDay: false,
          start: timestamp,
          end: timestamp + seed.eventHours * HOUR,
          startDate: null,
          endDate: null,
          startZone: 'America/New_York',
          endZone: 'America/New_York',
        };
  return {
    id: `sandbox-${seed.id}`,
    source: seed.source,
    accountId: seed.accountId,
    title: seed.title,
    preview: seed.body,
    timestamp,
    context: seed.context ?? 'work',
    ...(seed.label ? { label: seed.label } : {}),
    ...(seed.unread !== undefined ? { unread: seed.unread } : {}),
    ...(seed.direction ? { direction: seed.direction } : {}),
    ...(seed.id === 'pricing-slack-question' || SEEDS.some((item) => item.replyTo === seed.id)
      ? { thread: 'parent' as const }
      : {}),
    ...(seed.id === 'pricing-anna-slack' || seed.replyTo ? { thread: 'reply' as const } : {}),
    ...(when ? { when } : {}),
    ...(first
      ? {
          who: rowPerson(first, seed.source, seed.direction),
          from: seed.direction === 'outgoing' ? 'Me' : first.displayName,
        }
      : {}),
  };
}

export function createWorkspace(): SandboxWorkspace {
  const contacts = structuredClone(Object.values(PEOPLE));
  const records = SEEDS.map(recordOf);
  const recordContacts = Object.fromEntries(
    SEEDS.map((seed) => [`sandbox-${seed.id}`, (seed.people ?? []).map((id) => PEOPLE[id].id)]),
  );
  for (const contact of contacts) {
    const matching = records.filter((record) => recordContacts[record.id]?.includes(contact.id));
    contact.contentCount = matching.length;
    contact.lastInteractionAt =
      matching
        .filter((record) => (record.timestamp ?? 0) <= SANDBOX_NOW)
        .reduce((last, record) => Math.max(last, record.timestamp ?? 0), 0) || null;
  }
  const recordConversationKeys: Record<string, string> = {};
  const conversationMessages: Record<string, string[]> = {};
  const conversationKinds: SandboxWorkspace['conversationKinds'] = {};
  for (const seed of SEEDS) {
    if (!seed.conversationId) continue;
    const key = `${seed.source}:${seed.accountId}:${seed.conversationId}`;
    recordConversationKeys[`sandbox-${seed.id}`] = key;
    (conversationMessages[key] ??= []).push(`sandbox-${seed.id}`);
    if (seed.chatKind) conversationKinds[key] = seed.chatKind;
  }
  const conversations: InboxConversationRow[] = Object.entries(conversationMessages).map(([key, ids]) => {
    const grouped = ids
      .flatMap((id) => {
        const record = records.find((item) => item.id === id);
        return record ? [record] : [];
      })
      .sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0));
    const record = grouped.at(-1)!;
    const seed = SEEDS.find((item) => `sandbox-${item.id}` === record.id)!;
    const source = seed.source as InboxConversationRow['conversation']['source'];
    const starred = key.includes('pricing-anna');
    return {
      key,
      conversation: { source, accountId: seed.accountId, identity: { kind: 'native', id: seed.conversationId! } },
      representative: record,
      targetId: record.id,
      targetUnread: record.unread ?? false,
      messageCount: grouped.length,
      unreadCount: grouped.filter((item) => item.unread).length,
      stars: starred ? ['brief'] : [],
      starred,
      priorityGroup: null,
    };
  });
  return {
    now: SANDBOX_NOW,
    accounts: structuredClone(ACCOUNTS),
    contacts,
    groups: [
      {
        id: 'sandbox-group-launch',
        name: 'Launch team',
        rank: 1,
        level: 'forward',
        memberCount: 5,
        relationships: ['Product lead', 'Engineering lead', 'Growth lead'],
        origin: 'local',
      },
      {
        id: 'sandbox-group-friends',
        name: 'Friends',
        rank: 2,
        level: 'usual',
        memberCount: 1,
        relationships: ['Friend'],
        origin: 'local',
      },
    ],
    records,
    conversations,
    bodies: Object.fromEntries(SEEDS.map((seed) => [`sandbox-${seed.id}`, seed.body])),
    recordContacts,
    sourceCards: [
      {
        id: 'sandbox-google-card-anna',
        source: 'google-contacts',
        accountId: 'sandbox-google-contacts',
        contactId: PEOPLE.anna.id,
      },
      {
        id: 'sandbox-google-card-dev',
        source: 'google-contacts',
        accountId: 'sandbox-google-contacts',
        contactId: PEOPLE.dev.id,
      },
      {
        id: 'sandbox-apple-card-sam',
        source: 'apple-contacts',
        accountId: 'sandbox-apple-contacts',
        contactId: PEOPLE.sam.id,
      },
    ],
    recordConversationKeys,
    conversationMessages,
    threadParentIds: {
      'sandbox-pricing-anna-slack': 'sandbox-pricing-slack-question',
      ...Object.fromEntries(
        SEEDS.flatMap((seed) => (seed.replyTo ? [[`sandbox-${seed.id}`, `sandbox-${seed.replyTo}`]] : [])),
      ),
    },
    conversationKinds,
    mentionsSelf: SEEDS.flatMap((seed) => (seed.mentionsSelf ? [`sandbox-${seed.id}`] : [])),
    media: {
      'sandbox-pricing-anna-email': [
        {
          id: 'a'.repeat(64),
          filename: 'pricing-tier-chart.svg',
          mimeType: 'image/svg+xml',
          dataUrl:
            'data:image/svg+xml,' +
            encodeURIComponent(
              '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="180" viewBox="0 0 360 180"><rect width="360" height="180" fill="#f4efe7"/><text x="20" y="42" font-size="20" fill="#243444">Q3 pricing</text><rect x="30" y="85" width="80" height="60" fill="#7da7a0"/><rect x="140" y="65" width="80" height="80" fill="#d4a364"/><rect x="250" y="45" width="80" height="100" fill="#8b8dba"/><text x="53" y="165" font-size="14">Free</text><text x="160" y="165" font-size="14">Team</text><text x="265" y="165" font-size="14">Business</text></svg>',
            ),
        },
      ],
    },
  };
}
