import type { PreviewHandlers } from '../../src/renderer/preview/bridge';
import type {
  InspectionDetail,
  InspectionItem,
  InspectionSummary,
  PartyContact,
} from '../../src/shared/web/sourceInspection';
import type { SandboxRuntime } from './runtime';
import { identityForContact, type SandboxWorkspace } from './workspace';

export function visibleRecords(workspace: SandboxWorkspace, runtime: SandboxRuntime): InspectionItem[] {
  const removedRecords = new Set(runtime.read('removedRecordIds', [] as string[]));
  const removedAccounts = new Set(runtime.read('removedAccountIds', [] as string[]));
  const readRecords = new Set(runtime.read('read-record-ids', [] as string[]));
  return [...workspace.records, ...runtime.read('sent-records', [] as InspectionItem[])]
    .filter((record) => !removedRecords.has(record.id) && !removedAccounts.has(record.accountId ?? ''))
    .map((record) => (readRecords.has(record.id) ? { ...record, unread: false } : record));
}

function detail(workspace: SandboxWorkspace, runtime: SandboxRuntime, record: InspectionItem): InspectionDetail {
  const account = workspace.accounts.find((item) => item.id === record.accountId);
  const person = workspace.contacts.find((item) => item.id === record.who?.contact?.id);
  const party: PartyContact | null = person
    ? { id: person.id, name: person.displayName, verified: person.status === 'known' }
    : null;
  const identity = record.who?.identity ?? 'unknown@lumen.example';
  const body = workspace.bodies[record.id] ?? record.preview;
  const reactions = runtime.read('message-reactions', {} as Record<string, string[]>)[record.id] ?? [];
  const media = (workspace.media[record.id] ?? []).map((item) => ({
    id: item.id,
    filename: item.filename,
    mimeType: item.mimeType,
    size: null,
    bytes: null,
    state: 'downloaded' as const,
    error: null,
  }));
  const base = {
    id: record.id,
    accountId: record.accountId,
    accountLabel: account?.label ?? null,
    title: record.title,
    preview: record.preview,
    timestamp: record.timestamp,
    context: record.context,
    bodyMd: body,
    bodyFormat: record.id === 'sandbox-pricing-anna-email' ? ('html' as const) : ('text' as const),
    bodyStatus: 'ok' as const,
    enabled: true,
    fields: [
      { label: 'Source ID', value: record.id },
      { label: 'Revision', value: '1' },
    ],
  };
  const me = {
    role: 'to' as const,
    name: 'Alex Rivera',
    address: account?.address ?? 'alex@lumen.example',
    contact: null,
  };
  const from = { role: 'sender' as const, name: person?.displayName ?? identity, address: identity, contact: party };
  const sentAddresses = runtime.read('sent-recipient-addresses', {} as Record<string, string[]>)[record.id];
  const sentContacts = runtime.read('sent-record-contacts', {} as Record<string, string[]>)[record.id] ?? [];
  const roles =
    runtime.read<Record<string, Record<string, 'to' | 'cc' | 'bcc'>>>('sent-recipient-roles', {})[record.id] ?? {};
  const sentParties = sentAddresses?.map((address) => {
    const recipient = workspace.contacts.find(
      (contact) => sentContacts.includes(contact.id) && identityForContact(contact.id, record.source) === address,
    );
    return {
      role: roles[address] ?? ('to' as const),
      name: recipient?.displayName ?? address,
      address,
      contact: recipient
        ? { id: recipient.id, name: recipient.displayName, verified: recipient.status === 'known' }
        : null,
    };
  });
  const participants =
    record.direction === 'outgoing'
      ? [
          { ...me, role: 'sender' as const },
          ...(sentParties?.length ? sentParties : [{ ...from, role: 'to' as const }]),
        ]
      : [from, me];
  const when = record.when ?? {
    allDay: false,
    start: record.timestamp,
    end: (record.timestamp ?? 0) + 3_600_000,
    startDate: null,
    endDate: null,
    startZone: 'America/New_York',
    endZone: 'America/New_York',
  };
  const attendees = (workspace.recordContacts[record.id] ?? []).flatMap((id) => {
    const contact = workspace.contacts.find((item) => item.id === id);
    return contact
      ? [
          {
            role: 'attendee' as const,
            name: contact.displayName,
            address: identityForContact(contact.id, record.source),
            self: false,
            resource: false,
            optional: false,
            response: 'accepted',
            comment: null,
            additionalGuests: null,
            contact: { id: contact.id, name: contact.displayName, verified: true },
          },
        ]
      : [];
  });
  switch (record.source) {
    case 'gmail':
      return {
        ...base,
        source: 'gmail',
        ...(account?.address ? { accountAddress: account.address } : {}),
        participants,
        labels: ['INBOX', ...(record.unread ? ['UNREAD'] : [])],
        attachments: media,
        deepLinkUri: null,
      };
    case 'apple-mail':
      return {
        ...base,
        source: 'apple-mail',
        participants,
        mailbox: 'Inbox',
        read: !record.unread,
        flagged: false,
        attachments: [],
        deepLinkUri: null,
      };
    case 'outlook-mail':
      return {
        ...base,
        source: 'outlook-mail',
        participants,
        folder: 'Inbox',
        read: !record.unread,
        flagged: false,
        categories: [],
        attachments: [],
        deepLinkUri: null,
        retained: false,
      };
    case 'imessage':
      return {
        ...base,
        source: 'imessage',
        direction: record.direction ?? 'incoming',
        chat: {
          name: person?.displayName ?? identity,
          identifier: identity,
          isGroup: false,
          service: 'iMessage',
          receivingHandle: null,
          contact: party,
        },
        participants: [{ role: 'sender', self: record.direction === 'outgoing', address: identity, contact: party }],
        reactions: [],
        attachments: [],
        replyTo: null,
      };
    case 'whatsapp':
      return {
        ...base,
        source: 'whatsapp',
        direction: record.direction ?? 'incoming',
        chat: { name: person?.displayName ?? identity, kind: 'direct', contact: party },
        participants: [
          {
            role: 'sender',
            self: record.direction === 'outgoing',
            name: person?.displayName ?? null,
            address: identity,
            contact: party,
          },
        ],
        quoted: null,
        forwarded: false,
        editedAt: null,
        deleted: null,
        reactions: reactions.map((emoji) => ({
          emoji,
          sender: 'You',
          self: true,
          contact: null,
          timestamp: workspace.now,
        })),
        attachments: [],
      };
    case 'slack':
      return {
        ...base,
        source: 'slack',
        direction: record.direction ?? 'incoming',
        conversation: {
          name: record.label ?? record.title ?? '#general',
          kind: record.label?.startsWith('#') ? 'channel' : 'im',
          contact: record.label?.startsWith('#') ? null : party,
        },
        participants: [
          {
            role: 'sender',
            self: record.direction === 'outgoing',
            name: person?.displayName ?? null,
            address: identity,
            bot: false,
            contact: party,
          },
        ],
        editedAt: null,
        system: false,
        mentionsSelf: false,
        reactions: reactions.map((emoji) => ({ emoji, count: 1, self: true, by: ['You'] })),
        attachments: [],
        thread: null,
        deepLinkUri: null,
      };
    case 'teams': {
      const own = record.direction === 'outgoing';
      return {
        ...base,
        source: 'teams',
        direction: record.direction ?? 'incoming',
        conversation: {
          name: record.label ?? record.title ?? 'Teams chat',
          kind: workspace.conversationKinds[workspace.recordConversationKeys[record.id] ?? ''] ?? 'direct',
        },
        parent: workspace.threadParentIds[record.id] ?? null,
        mentionsSelf: workspace.mentionsSelf.includes(record.id),
        deepLinkUri: null,
        // The author only: the user for an own message, else the member with a verified email (identityForContact).
        participants: [
          own
            ? { role: 'sender', self: true, name: me.name, address: me.address, contact: null }
            : { role: 'sender', self: false, name: person?.displayName ?? null, address: identity, contact: party },
        ],
        reactions: reactions.map((emoji) => ({
          emoji,
          sender: 'You',
          self: true,
          contact: null,
          timestamp: record.timestamp ?? workspace.now,
        })),
        files: [],
        editedAt: null,
        teamsRevision: 1,
      };
    }
    case 'google-calendar':
      return {
        ...base,
        source: 'google-calendar',
        calendar: { id: 'sandbox-work-calendar', name: 'Work', timeZone: 'America/New_York', primary: true },
        when,
        status: 'confirmed',
        cancelledAt: null,
        eventType: 'default',
        recurrence: null,
        participants: attendees,
        attendeesOmitted: false,
        location: 'Lumen studio',
        conference: null,
        attachments: [],
        transparency: 'opaque',
        visibility: 'default',
        deepLinkUri: null,
      };
    case 'apple-calendar':
      return {
        ...base,
        source: 'apple-calendar',
        calendar: { id: 'sandbox-personal-calendar', name: 'Personal', kind: 'local', subscribed: false },
        when,
        floating: false,
        status: 'confirmed',
        cancelledAt: null,
        removedAt: null,
        availability: 'busy',
        recurrence: null,
        participants: attendees.map((item) => ({
          role: 'attendee' as const,
          name: item.name,
          address: item.address,
          self: false,
          resource: false,
          status: 'accepted',
          participantRole: 'required',
          participantType: 'person',
          contact: item.contact,
        })),
        location: 'Listening room',
        structuredLocation: null,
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
        noteDate: new Date(record.timestamp ?? workspace.now).toISOString().slice(0, 10),
        dateSource: 'modified',
        createdAt: record.timestamp,
        modifiedAt: record.timestamp,
        tags: ['product'],
        properties: [],
        propertiesState: 'none',
        removed: null,
        links: [],
        bodyLinks: [],
        openInObsidian: { available: true, reason: null },
      };
    case 'google-drive':
      return {
        ...base,
        source: 'google-drive',
        fileId: record.id,
        mimeType: 'application/vnd.google-apps.document',
        description: body,
        ownerNames: ['Alex Rivera'],
        ownerEmails: ['alex@lumen.example'],
        parentNames: ['Product'],
        createdAt: record.timestamp,
        modifiedAt: record.timestamp,
        size: null,
        webViewLink: 'https://drive.google.com/',
        providerRevision: '1',
      };
  }
}

export function createRecordHandlers(workspace: SandboxWorkspace, runtime: SandboxRuntime): PreviewHandlers {
  const inspect = (id: string) => {
    const item = visibleRecords(workspace, runtime).find((record) => record.id === id);
    return item ? detail(workspace, runtime, item) : null;
  };
  return {
    inspectionSummaries: (): InspectionSummary[] =>
      workspace.accounts
        .filter((account) => account.source !== 'apple-contacts' && account.source !== 'google-contacts')
        .map((account) => ({
          source: account.source as InspectionSummary['source'],
          accountId: account.id,
          label: account.label,
          count: visibleRecords(workspace, runtime).filter((record) => record.accountId === account.id).length,
          enabled: !runtime.read('removedAccountIds', [] as string[]).includes(account.id),
          phase: 'idle',
          lastSuccess: workspace.now,
          lowerBound: workspace.now - 90 * 86_400_000,
          pendingBodies: 0,
          pendingAttachments: 0,
          failedAttachments: 0,
          ...(account.address ? { address: account.address } : {}),
          ...(account.source === 'slack'
            ? { slack: { selected: 4, importing: 0, pausedUntil: null, sessionLost: false, windowDays: 365 } }
            : {}),
          ...(account.source === 'apple-calendar'
            ? { access: 'fullAccess' as const, upperBound: workspace.now + 180 * 86_400_000 }
            : {}),
          ...(account.source === 'google-calendar' ? { upperBound: workspace.now + 180 * 86_400_000 } : {}),
          ...(account.source === 'obsidian' ? { vaultAccess: 'connected' as const } : {}),
        })),
    listInspectedContent: ({ source, accountId, limit, cursor }) => {
      const rows = visibleRecords(workspace, runtime)
        .filter((record) => record.source === source && (!accountId || record.accountId === accountId))
        .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
      const offset = Number(cursor ?? 0) || 0;
      return {
        rows: rows.slice(offset, offset + limit),
        nextCursor: offset + limit < rows.length ? String(offset + limit) : null,
      };
    },
    inspectContent: inspect,
    inspectInboxContext: ({ recordId }) => inspect(recordId),
    inspectAskThreadContent: ({ recordId }) => inspect(recordId),
    inspectContactEmail: ({ messageId }) => inspect(messageId),
    setRecordRead: (id, read) => {
      const values = new Set(runtime.read('read-record-ids', [] as string[]));
      if (read) values.add(id);
      else values.delete(id);
      runtime.write('read-record-ids', [...values]);
    },
  };
}
