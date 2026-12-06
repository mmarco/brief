/** Open views: a record's detail, an Inbox conversation target, and a person's page. */
import type { PreviewHandlers } from '../bridge.js';
import type { ContactComposition, ContactIdentityView } from '../../../shared/web/contactComposition.js';
import type { InspectionDetail, InspectionItem, PartyContact } from '../../../shared/web/sourceInspection.js';
import type { ContactDetail, ContactSummary } from '../../../shared/web/types.js';
import { ACCOUNTS, NOW, PEOPLE_LIST } from './cast.js';
import { INBOX_ROWS } from './records.js';
import { findMessage } from './threads.js';

/** Longer bodies for the records a designer is most likely to open; the rest show their preview. */
const BODIES: Record<string, string> = {
  'preview-gmail-roadmap': [
    'Hi Alex,',
    '',
    'I folded in the feedback from Tuesday. The biggest change is moving **Search ahead of Compose** — the research',
    'was clear that people look things up far more often than they write.',
    '',
    'What changed:',
    '',
    '- Search moves to Q3, Compose to early Q4',
    '- Contacts cleanup stays where it was',
    '- We drop the weekly digest; nobody asked for it',
    '',
    'Can you take a look before Friday? Comments in the doc are fine.',
    '',
    'Thanks,',
    'Maya',
  ].join('\n'),
  'preview-obsidian-inbox-principles': [
    '# Inbox principles',
    '',
    '1. **One row, one person.** A row leads with who it is about.',
    '2. **Counts are per message**, never per conversation.',
    '3. Surrounding context never marks anything read.',
    '',
    '> The inbox is a reading surface first and a triage surface second.',
    '',
    'Related: [[Reading notes — Calm Technology]]',
  ].join('\n'),
};

const party = (c: ContactSummary | undefined): PartyContact | null =>
  c ? { id: c.id, name: c.displayName, verified: true } : null;

const personOf = (item: InspectionItem): ContactSummary | undefined =>
  PEOPLE_LIST.find((p) => p.id === item.who?.contact?.id);

export function detailOf(item: InspectionItem): InspectionDetail | null {
  const base = {
    id: item.id,
    accountId: item.accountId,
    accountLabel: Object.values(ACCOUNTS).find((a) => a.id === item.accountId)?.label ?? null,
    title: item.title,
    preview: item.preview,
    timestamp: item.timestamp,
    context: item.context,
    bodyMd: BODIES[item.id] ?? item.preview,
    bodyFormat: 'text' as const,
    bodyStatus: 'ok' as const,
    enabled: true,
    fields: [{ label: 'Source ID', value: item.id }],
  };
  const person = personOf(item);
  const identity = item.who?.identity ?? 'unknown';
  switch (item.source) {
    case 'gmail':
      return {
        ...base,
        source: 'gmail',
        bodyFormat: 'html',
        accountAddress: ACCOUNTS.gmail.label,
        participants: item.who?.to
          ? [
              { role: 'sender', name: 'Alex Rivera', address: ACCOUNTS.gmail.label, contact: null },
              { role: 'to', name: person?.displayName ?? identity, address: identity, contact: party(person) },
            ]
          : [
              { role: 'sender', name: person?.displayName ?? identity, address: identity, contact: party(person) },
              { role: 'to', name: 'Alex Rivera', address: ACCOUNTS.gmail.label, contact: null },
            ],
        labels: ['INBOX', ...(item.unread ? ['UNREAD'] : [])],
        // Made-up files in each chip state, and a link for the header's "Open in Gmail" (unify-inbox-reader-headers).
        attachments: [
          {
            id: `${item.id}-plan`,
            filename: 'Quarterly plan.pdf',
            mimeType: 'application/pdf',
            size: 430_080,
            bytes: 430_080,
            state: 'downloaded',
            error: null,
          },
          {
            id: `${item.id}-budget`,
            filename: 'Budget.xlsx',
            mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            size: 59_392,
            bytes: 59_392,
            state: 'downloaded',
            error: null,
          },
          {
            id: `${item.id}-image1`,
            filename: 'image001.png',
            mimeType: 'image/png',
            size: 8046,
            bytes: null,
            state: 'failed',
            error: null,
          },
          {
            id: `${item.id}-image2`,
            filename: 'image002.png',
            mimeType: 'image/png',
            size: 2892,
            bytes: null,
            state: 'downloading',
            error: null,
          },
        ],
        deepLinkUri: 'https://mail.google.com/mail/u/0/#all/preview',
      };
    case 'imessage':
      return {
        ...base,
        source: 'imessage',
        direction: item.direction ?? 'incoming',
        chat: {
          name: person?.displayName ?? identity,
          identifier: identity,
          isGroup: false,
          service: 'iMessage',
          receivingHandle: null,
          contact: party(person),
        },
        participants: [
          { role: 'sender', self: item.direction === 'outgoing', address: identity, contact: party(person) },
        ],
        reactions: [],
        attachments: [],
        replyTo: null,
      };
    case 'slack':
      return {
        ...base,
        source: 'slack',
        direction: 'incoming',
        conversation: { name: item.label ?? '#general', kind: 'channel', contact: null },
        participants: [
          {
            role: 'sender',
            self: false,
            name: person?.displayName ?? null,
            address: identity,
            bot: false,
            contact: party(person),
          },
        ],
        editedAt: null,
        system: false,
        mentionsSelf: false,
        reactions: [{ emoji: '👀', count: 2, self: true, by: ['You', 'Maya Chen'] }],
        attachments: [],
        thread: null,
        deepLinkUri: null,
      };
    case 'apple-notes':
      return { ...base, source: 'apple-notes', participants: [], deepLinkUri: null };
    case 'obsidian':
      return {
        ...base,
        source: 'obsidian',
        bodyFormat: 'markdown',
        folder: 'Product',
        noteDate: new Date(item.timestamp ?? NOW).toISOString().slice(0, 10),
        dateSource: 'modified',
        createdAt: item.timestamp,
        modifiedAt: item.timestamp,
        tags: ['product', 'inbox'],
        properties: [],
        propertiesState: 'none',
        removed: null,
        links: [],
        bodyLinks: [],
        openInObsidian: { available: true, reason: null },
      };
    default:
      return null;
  }
}

function identityView(kind: 'email' | 'phone', value: string, label: string, records: number): ContactIdentityView {
  return {
    kind,
    value,
    label,
    displayName: label,
    entityKind: 'person',
    entityReason: 'card',
    attachedRule: 'root',
    attachedTo: null,
    sources: ['gmail'],
    records,
    seenIn: [
      { source: 'gmail', accountId: ACCOUNTS.gmail.id, account: ACCOUNTS.gmail.label, records, cardRecordId: null },
    ],
    origin: 'card',
    placedByUser: false,
    shared: null,
  };
}

export function contactDetail(contact: ContactSummary): ContactDetail {
  const handle = contact.displayName.split(' ')[0]?.toLowerCase() ?? 'person';
  return {
    ...contact,
    identifiers: [{ kind: 'email', value: `${handle}@northwind.example`, source: 'gmail' }],
    metadataJson: null,
    profile: null,
    detailsRevision: '0'.repeat(64),
  };
}

function composition(contact: ContactSummary): ContactComposition {
  const handle = contact.displayName.split(' ')[0]?.toLowerCase() ?? 'person';
  return {
    contactId: contact.id,
    kind: contact.kind ?? 'person',
    created: false,
    identities: [
      identityView('email', `${handle}@northwind.example`, contact.displayName, contact.contentCount),
      identityView('phone', '+1 555 0100', contact.displayName, 12),
    ],
    cards: [],
    decisions: [],
  };
}

export const detailHandlers: PreviewHandlers = {
  inspectContent: (id) => {
    const item = findMessage(id);
    return item ? detailOf(item) : null;
  },
  inspectInboxContext: ({ recordId }) => {
    const item = findMessage(recordId);
    return item ? detailOf(item) : null;
  },
  messageStarStates: (ids) =>
    ids.map((recordId) => ({ recordId, starred: false, sync: 'provider', failure: null, providerOrigin: null })),
  resolveInboxConversationTarget: ({ scope, recordId }) => {
    const row = INBOX_ROWS.find((r) => r.targetId === recordId);
    if (!row) return null;
    return {
      // The request's optional keys may arrive as undefined; the target's are absent instead.
      scope: Object.fromEntries(Object.entries(scope).filter(([, v]) => v !== undefined)),
      conversation: row.conversation,
      key: row.key,
      recordId: row.targetId,
      qualifying: true,
      attention: row.targetAttention ?? null,
      latestId: row.targetId,
      previousId: null,
      nextId: null,
      messageCount: row.messageCount,
      stars: row.stars,
      starred: row.starred,
      ...(row.hiddenStars ? { hiddenStars: row.hiddenStars } : {}),
    };
  },
  getContact: (id) => {
    const contact = PEOPLE_LIST.find((c) => c.id === id);
    return contact ? contactDetail(contact) : null;
  },
  getContactComposition: (id) => {
    const contact = PEOPLE_LIST.find((c) => c.id === id);
    return contact ? composition(contact) : null;
  },
};
