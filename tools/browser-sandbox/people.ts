import type { PreviewHandlers } from '../../src/renderer/preview/bridge';
import type { ContactGroup } from '../../src/shared/web/contactManagement';
import type { ContactComposition, ContactDecision, ContactIdentityView } from '../../src/shared/web/contactComposition';
import type {
  ContactInteraction,
  ContactSummary,
  ContactDetail,
  ContactReplyChannel,
} from '../../src/shared/web/types';
import { visibleRecords } from './records';
import type { SandboxRuntime } from './runtime';
import { identityForContact, phoneForContact, type SandboxWorkspace } from './workspace';

import { contactDefaults as DEFAULTS, groupMembers } from './contactPolicy';
const INTERACTION_SOURCES = new Set([
  'gmail',
  'apple-mail',
  'outlook-mail',
  'slack',
  'teams',
  'imessage',
  'whatsapp',
  'apple-notes',
  'apple-calendar',
  'google-calendar',
]);

export function createPeopleHandlers(workspace: SandboxWorkspace, runtime: SandboxRuntime): PreviewHandlers {
  const groups = () => runtime.read('contact-groups', workspace.groups);
  const memberships = () => runtime.read('contact-group-members', groupMembers);
  const profileChanges = () => runtime.read('contact-profiles', {} as Record<string, Partial<ContactSummary>>);
  const aliases = () => runtime.read('contact-aliases', {} as Record<string, string>);
  const movedRecords = () => runtime.read('contact-record-moves', {} as Record<string, string>);
  const identityHolders = () => runtime.read('identity-holders', {} as Record<string, string[]>);
  const decisions = () => runtime.read('contact-decisions', {} as Record<string, ContactDecision[]>);
  const resolves = (id: string) => aliases()[id] ?? id;
  const involves = (recordId: string, id: string) => {
    const sentContacts = runtime.read('sent-record-contacts', {} as Record<string, string[]>)[recordId];
    if (sentContacts) return sentContacts.some((personId) => resolves(personId) === id);
    const record = visibleRecords(workspace, runtime).find((item) => item.id === recordId);
    const identity = record?.who?.identity;
    const key = identity
      ? `${identity.includes('@') ? 'email' : identity.startsWith('+') ? 'phone' : 'handle'}:${identity}`
      : null;
    if (key && identityHolders()[key]) return identityHolders()[key]?.includes(id) ?? false;
    return (
      movedRecords()[recordId] === id ||
      (!movedRecords()[recordId] &&
        (
          workspace.recordContacts[recordId] ?? [record?.who?.contact?.id].filter((value): value is string => !!value)
        ).some((personId) => resolves(personId) === id))
    );
  };
  const contacts = (): ContactSummary[] =>
    [...workspace.contacts, ...runtime.read('created-contacts', [] as ContactSummary[])]
      .filter(
        (contact) =>
          !runtime.read('deleted-contact-ids', [] as string[]).includes(contact.id) && !aliases()[contact.id],
      )
      .map((contact) => ({
        ...contact,
        ...profileChanges()[contact.id],
        groups: groups()
          .filter((group) => memberships()[group.id]?.includes(contact.id))
          .map((group) => ({
            id: group.id,
            name: group.name,
            rank: group.rank,
            level: group.level,
            ...(group.origin ? { origin: group.origin } : {}),
          })),
        contentCount: visibleRecords(workspace, runtime).filter((record) => involves(record.id, contact.id)).length,
      }));
  const found = (id: string) => contacts().find((contact) => contact.id === id);
  const detail = (id: string): ContactDetail | null => {
    const contact = found(resolves(id));
    if (!contact) return null;
    const email = identityForContact(contact.id, 'gmail');
    return {
      ...contact,
      identifiers:
        contact.status === 'unknown'
          ? [{ kind: 'phone', value: phoneForContact(contact.id), source: 'apple-contacts' }]
          : [{ kind: 'email', value: email, source: 'google-contacts' }],
      organization: contact.kind === 'service' ? null : 'Lumen',
      metadataJson: null,
      profile: {
        name: profileChanges()[id]?.displayName ?? null,
        relationship: contact.relationship ?? null,
        relationshipKind: null,
        created: runtime.read('created-contacts', [] as ContactSummary[]).some((item) => item.id === id),
        hidden: runtime.read('contact-hidden', {} as Record<string, boolean>)[id] ?? false,
        cardName: contact.nameKnown ? contact.displayName : null,
      },
      detailsRevision: `sandbox:${id}:1`,
    };
  };
  const interactions = (id: string): ContactInteraction[] =>
    visibleRecords(workspace, runtime)
      .filter(
        (record) => INTERACTION_SOURCES.has(record.source) && involves(record.id, resolves(id)) && record.accountId,
      )
      .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))
      .map((record) => {
        const sender =
          record.direction === 'outgoing' || record.who?.to
            ? { kind: 'self' as const, name: 'Me', identity: null }
            : { kind: 'contact' as const, name: record.who?.name ?? null, identity: record.who?.identity ?? null };
        const key = workspace.recordConversationKeys[record.id];
        return {
          recordId: record.id,
          accountId: record.accountId!,
          source: record.source as ContactInteraction['source'],
          timestamp: record.timestamp,
          allDay: record.when?.allDay ?? false,
          title: record.title,
          preview: record.preview,
          parties: [],
          sender,
          excerpt: workspace.bodies[record.id] ?? record.preview,
          excerptTruncated: false,
          bodyStatus: 'ok' as const,
          bodyFormat: 'text' as const,
          conversation:
            key && ['slack', 'imessage', 'whatsapp'].includes(record.source)
              ? {
                  key,
                  name: record.label ?? record.title ?? record.who?.name ?? 'Conversation',
                  kind:
                    record.source === 'slack' &&
                    !workspace.conversations.find((row) => row.key === key)?.conversation.identity.id.startsWith('D')
                      ? ('group' as const)
                      : ('direct' as const),
                  memberCount:
                    record.source === 'slack' &&
                    !workspace.conversations.find((row) => row.key === key)?.conversation.identity.id.startsWith('D')
                      ? 4
                      : 2,
                }
              : null,
          ...(key
            ? {
                conversationKey: key,
                conversationLabel: record.label ?? record.title ?? record.who?.name ?? 'Conversation',
              }
            : {}),
          event: record.when
            ? {
                start: record.when.start,
                end: record.when.end,
                allDay: record.when.allDay,
                canceled: false,
                removed: false,
                organizer: sender,
                selfAttends: true,
                others: (workspace.recordContacts[record.id]?.length ?? 1) - 1,
              }
            : null,
          attachments: { coverage: 'complete' as const, attachments: [] },
        };
      });
  const activeGroups = () => groups().map((group) => ({ ...group, memberCount: memberships()[group.id]?.length ?? 0 }));
  const review = () => {
    const unknown = found('sandbox-contact-unknown');
    return unknown?.status === 'unknown'
      ? {
          kind: 'new-sender' as const,
          contactId: unknown.id,
          identity: { kind: 'phone' as const, value: '+14155550142' },
          identifier: '+1 415 555 0142',
          suggestion: null,
          revision: 'sandbox-review-1',
          messageCount: 1,
          latest: {
            recordId: 'sandbox-unknown-imessage',
            source: 'imessage' as const,
            accountId: 'sandbox-imessage',
            at: workspace.now - 3 * 3_600_000,
            snippet: 'Hi, this is Jordan Lee. I am outside with your parcel.',
          },
          decided: false,
        }
      : null;
  };
  const channels = (id: string): ContactReplyChannel[] => {
    const person = found(resolves(id));
    if (!person || person.kind === 'service' || person.status === 'unknown') return [];
    const records = visibleRecords(workspace, runtime).filter((record) => involves(record.id, resolves(id)));
    const eligible = ['slack', 'whatsapp', 'imessage', 'gmail', 'apple-mail', 'outlook-mail'] as const;
    const base = eligible.flatMap((source): ContactReplyChannel[] => {
      const matching = records
        .filter(
          (record) =>
            record.source === source &&
            (source !== 'slack' ||
              workspace.conversations
                .find((row) => row.key === workspace.recordConversationKeys[record.id])
                ?.conversation.identity.id.startsWith('D')),
        )
        .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
      const newest = matching[0];
      if (!newest?.accountId) return [];
      const account = workspace.accounts.find((item) => item.id === newest.accountId);
      if (!account) return [];
      const address = identityForContact(person.id, source);
      const key = workspace.recordConversationKeys[newest.id];
      const row = workspace.conversations.find((item) => item.key === key);
      return [
        {
          source,
          accountId: account.id,
          accountLabel: account.label,
          address,
          label: address,
          conversation:
            row && (source === 'slack' || source === 'whatsapp' || source === 'imessage')
              ? { source, accountId: account.id, nativeConversationId: row.conversation.identity.id }
              : null,
          ...(source === 'imessage' ? { imessageService: 'imessage' as const } : {}),
          lastUsedAt: newest.timestamp,
          chosenAt: null,
          draftRef: null,
        },
      ];
    });
    const choice = runtime.read(
      'contact-reply-choices',
      {} as Record<
        string,
        { source: string; accountId: string; address: string; draftRef: string | null; chosenAt: number }
      >,
    )[id];
    return base
      .map((channel) =>
        choice &&
        choice.source === channel.source &&
        choice.accountId === channel.accountId &&
        choice.address === channel.address
          ? { ...channel, chosenAt: choice.chosenAt, draftRef: choice.draftRef }
          : channel,
      )
      .sort((a, b) => (b.chosenAt ?? 0) - (a.chosenAt ?? 0) || (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0));
  };
  const composition = (id: string): ContactComposition | null => {
    const person = found(resolves(id));
    if (!person) return null;
    const owned = visibleRecords(workspace, runtime).filter((record) => involves(record.id, person.id));
    const removedAccounts = new Set([...runtime.read('removedAccountIds', [] as string[])]);
    const removedCards = new Set([...runtime.read('removedRecordIds', [] as string[])]);
    const cards = workspace.sourceCards
      .filter(
        (card) =>
          resolves(card.contactId) === person.id && !removedAccounts.has(card.accountId) && !removedCards.has(card.id),
      )
      .map((card) => {
        const account = workspace.accounts.find((item) => item.id === card.accountId);
        const address = identityForContact(person.id, 'gmail');
        return {
          recordId: card.id,
          source: card.source,
          name: person.displayName,
          account: account?.label ?? '',
          accountId: card.accountId,
          nativeKey: card.id,
          fields: [{ label: 'Email', value: address }],
          identifiers: [{ kind: 'email' as const, value: address, label: 'work' }],
          details: [],
        };
      });
    const values = [
      ...new Set([
        ...owned.flatMap((record) => (record.who?.identity ? [record.who.identity] : [])),
        ...Object.entries(identityHolders()).flatMap(([key, holders]) =>
          holders.includes(person.id) ? [key.slice(key.indexOf(':') + 1)] : [],
        ),
      ]),
    ];
    const extras =
      runtime.read(
        'contact-extra-identities',
        {} as Record<string, Array<{ kind: 'email' | 'phone' | 'handle'; value: string }>>,
      )[person.id] ?? [];
    const identities: ContactIdentityView[] = [
      ...values.map((value) => ({
        kind: value.includes('@')
          ? ('email' as const)
          : value.startsWith('+')
            ? ('phone' as const)
            : ('handle' as const),
        value,
      })),
      ...extras,
    ].map((identity) => {
      const matching = owned.filter((record) => record.who?.identity === identity.value);
      const seenIn = [
        ...new Set(matching.map((record) => record.accountId).filter((accountId): accountId is string => !!accountId)),
      ].map((accountId) => {
        const account = workspace.accounts.find((item) => item.id === accountId)!;
        return {
          source: account.source,
          accountId,
          account: account.label,
          records: matching.filter((record) => record.accountId === accountId).length,
          cardRecordId: null,
        };
      });
      const attached = extras.some((item) => item.kind === identity.kind && item.value === identity.value);
      return {
        ...identity,
        label: person.displayName,
        displayName: person.displayName,
        entityKind: person.kind ?? 'person',
        entityReason: attached ? 'user' : 'card',
        attachedRule: attached ? 'user-attach' : 'root',
        attachedTo: null,
        sources: [...new Set(seenIn.map((sighting) => sighting.source))],
        records: matching.length,
        seenIn,
        origin: attached ? 'attached' : 'matched',
        placedByUser: attached,
        shared: null,
      };
    });
    return {
      contactId: person.id,
      kind: person.kind ?? 'person',
      created: runtime.read('created-contacts', [] as ContactSummary[]).some((item) => item.id === person.id),
      identities,
      cards,
      decisions: decisions()[person.id] ?? [],
    };
  };

  return {
    listContacts: () => contacts(),
    listContactsPage: (options) => {
      let items = contacts();
      if (options?.filter === 'people') items = items.filter((item) => item.kind !== 'service');
      if (options?.filter === 'services') items = items.filter((item) => item.kind === 'service');
      if (options?.query)
        items = items.filter((item) =>
          `${item.displayName} ${item.relationship ?? ''}`.toLowerCase().includes(options.query!.toLowerCase()),
        );
      const all = contacts();
      const offset = Number(options?.cursor ?? 0) || 0;
      const limit = options?.limit ?? 50;
      return {
        items: items.slice(offset, offset + limit),
        nextCursor: offset + limit < items.length ? String(offset + limit) : null,
        total: items.length,
        counts: {
          all: all.length,
          people: all.filter((item) => item.kind !== 'service').length,
          services: all.filter((item) => item.kind === 'service').length,
        },
        statusCounts: {
          all: all.length,
          known: all.filter((item) => item.status === 'known').length,
          unknown: all.filter((item) => item.status === 'unknown').length,
        },
      };
    },
    getContact: detail,
    getContactComposition: composition,
    listIdentitiesPage: ({ filter, limit, cursor }) => {
      const grouped = new Map<
        string,
        {
          kind: 'email' | 'phone' | 'handle';
          value: string;
          label: string | null;
          origin: 'matched' | 'attached';
          sources: string[];
          records: number;
          holders: Array<{ id: string; name: string; nameKnown: boolean }>;
        }
      >();
      for (const person of contacts())
        for (const identity of composition(person.id)?.identities ?? []) {
          if (identity.kind === 'card') continue;
          const key = `${identity.kind}:${identity.value}`;
          const row = grouped.get(key) ?? {
            kind: identity.kind,
            value: identity.value,
            label: null,
            origin: identity.origin === 'attached' ? ('attached' as const) : ('matched' as const),
            sources: [],
            records: 0,
            holders: [],
          };
          row.sources = [...new Set([...row.sources, ...identity.sources])];
          row.records += identity.records;
          row.holders.push({ id: person.id, name: person.displayName, nameKnown: person.nameKnown ?? true });
          grouped.set(key, row);
        }
      const all = [...grouped.values()].sort((a, b) => a.value.localeCompare(b.value));
      const filtered = all.filter(
        (row) =>
          filter === 'all' ||
          (filter === 'shared' && row.holders.length > 1) ||
          (filter === 'attached' && row.origin === 'attached') ||
          (filter === 'unnamed' && row.holders.some((holder) => !holder.nameKnown)),
      );
      const offset = Number(cursor ?? 0) || 0;
      return {
        items: filtered.slice(offset, offset + limit),
        nextCursor: offset + limit < filtered.length ? String(offset + limit) : null,
        updating: false,
        counts: {
          all: all.length,
          shared: all.filter((row) => row.holders.length > 1).length,
          attached: all.filter((row) => row.origin === 'attached').length,
          unnamed: all.filter((row) => row.holders.some((holder) => !holder.nameKnown)).length,
        },
      };
    },
    previewIdentity: (kind, value) => {
      const normalized = value.trim();
      const error = !normalized
        ? ('empty' as const)
        : kind === 'email' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normalized)
          ? ('invalid-email' as const)
          : kind === 'phone' && !/^\+?[0-9\s()-]{7,}$/.test(normalized)
            ? ('invalid-phone' as const)
            : null;
      const holders = contacts().filter((person) =>
        composition(person.id)?.identities.some((item) => item.kind === kind && item.value === normalized),
      );
      const records = visibleRecords(workspace, runtime).filter((record) => record.who?.identity === normalized);
      return {
        identity: error ? null : { kind, value: normalized },
        error,
        holders: holders.map((person) => ({
          id: person.id,
          name: person.displayName,
          nameKnown: person.nameKnown ?? true,
        })),
        records: records.length,
        sources: [...new Set(records.map((record) => record.source))],
      };
    },
    createContact: (input) => {
      const id = `sandbox-contact-${crypto.randomUUID()}`;
      const created: ContactSummary = {
        id,
        displayName: input.name,
        avatarUri: null,
        lastInteractionAt: null,
        contentCount: 0,
        kind: 'person',
        nameKnown: true,
        status: 'known',
        identityCount: input.identities?.length ?? 0,
        relationship: input.relationship ?? null,
        favorite: false,
      };
      runtime.write('created-contacts', [...runtime.read('created-contacts', [] as ContactSummary[]), created]);
      if (input.groupIds?.length) {
        const values = memberships();
        for (const groupId of input.groupIds) values[groupId] = [...new Set([...(values[groupId] ?? []), id])];
        runtime.write('contact-group-members', values);
      }
      if (input.identities?.length) {
        const values = runtime.read(
          'contact-extra-identities',
          {} as Record<string, Array<{ kind: 'email' | 'phone' | 'handle'; value: string }>>,
        );
        values[id] = input.identities.map((item) => ({ kind: item.kind, value: item.value }));
        runtime.write('contact-extra-identities', values);
      }
      return { contactId: id };
    },
    previewContactMerge: (leftId, rightId) => {
      const left = found(resolves(leftId));
      const right = found(resolves(rightId));
      if (!left || !right || left.id === right.id) throw new Error('The Contacts cannot be merged.');
      return {
        left: {
          id: left.id,
          displayName: left.displayName,
          identityCount: composition(left.id)?.identities.length ?? 0,
          itemCount: left.contentCount,
          revision: `sandbox:${left.id}:1`,
        },
        right: {
          id: right.id,
          displayName: right.displayName,
          identityCount: composition(right.id)?.identities.length ?? 0,
          itemCount: right.contentCount,
          revision: `sandbox:${right.id}:1`,
        },
        survivorId: left.id,
        digest: `sandbox-merge:${left.id}:${right.id}`,
      };
    },
    mergeContacts: (leftId, rightId, digest) => {
      if (digest !== `sandbox-merge:${leftId}:${rightId}` || !found(leftId) || !found(rightId))
        throw new Error('The merge preview changed.');
      const leftIdentity = composition(leftId)?.identities[0];
      const rightIdentity = composition(rightId)?.identities[0];
      if (!leftIdentity || !rightIdentity) throw new Error('Both Contacts need identities.');
      const decidedAt = workspace.now + Object.values(decisions()).flat().length + 1;
      const decision: ContactDecision = {
        decision: 'merge',
        decidedAt,
        pairs: [
          {
            a: { kind: leftIdentity.kind, value: leftIdentity.value },
            b: { kind: rightIdentity.kind, value: rightIdentity.value },
          },
        ],
        a: [{ kind: leftIdentity.kind, value: leftIdentity.value }],
        b: [{ kind: rightIdentity.kind, value: rightIdentity.value }],
      };
      runtime.write('contact-decisions', { ...decisions(), [leftId]: [...(decisions()[leftId] ?? []), decision] });
      runtime.write('contact-decision-undo', {
        ...runtime.read(
          'contact-decision-undo',
          {} as Record<number, { kind: 'merge' | 'split'; leftId: string; rightId: string; recordIds?: string[] }>,
        ),
        [decidedAt]: { kind: 'merge', leftId, rightId },
      });
      runtime.write('contact-aliases', { ...aliases(), [rightId]: leftId });
      return { pending: true };
    },
    // The sandbox lists no name-match review item, so any decision meets a group that changed.
    decideContactNameMatch: () => ({ ok: false, reason: 'changed' }),
    splitContactIdentity: (id, identity) => {
      const person = found(resolves(id));
      if (!person) throw new Error('The Contact no longer exists.');
      const newId = `sandbox-contact-${crypto.randomUUID()}`;
      const created: ContactSummary = {
        ...person,
        id: newId,
        displayName: identity.value,
        contentCount: 0,
        favorite: false,
      };
      runtime.write('created-contacts', [...runtime.read('created-contacts', [] as ContactSummary[]), created]);
      const moved = movedRecords();
      const recordIds: string[] = [];
      for (const record of visibleRecords(workspace, runtime))
        if (record.who?.identity === identity.value && involves(record.id, person.id)) {
          moved[record.id] = newId;
          recordIds.push(record.id);
        }
      runtime.write('contact-record-moves', moved);
      const other = composition(person.id)?.identities.find((item) => item.value !== identity.value);
      if (other) {
        const decidedAt = workspace.now + Object.values(decisions()).flat().length + 1;
        const decision: ContactDecision = {
          decision: 'split',
          decidedAt,
          pairs: [{ a: { kind: other.kind, value: other.value }, b: identity }],
          a: [{ kind: other.kind, value: other.value }],
          b: [identity],
        };
        runtime.write('contact-decisions', {
          ...decisions(),
          [person.id]: [...(decisions()[person.id] ?? []), decision],
        });
        runtime.write('contact-decision-undo', {
          ...runtime.read(
            'contact-decision-undo',
            {} as Record<number, { kind: 'merge' | 'split'; leftId: string; rightId: string; recordIds?: string[] }>,
          ),
          [decidedAt]: { kind: 'split', leftId: person.id, rightId: newId, recordIds },
        });
      }
      return { pending: true };
    },
    undoContactDecision: (id, version) => {
      const current = decisions()[id]?.find(
        (item) =>
          item.decision === version.decision &&
          item.decidedAt === version.decidedAt &&
          JSON.stringify(item.pairs) === JSON.stringify(version.pairs),
      );
      const undo = runtime.read(
        'contact-decision-undo',
        {} as Record<number, { kind: 'merge' | 'split'; leftId: string; rightId: string; recordIds?: string[] }>,
      )[version.decidedAt];
      if (!current || !undo) throw new Error('The Contact decision changed.');
      if (undo.kind === 'merge') {
        const values = aliases();
        delete values[undo.rightId];
        runtime.write('contact-aliases', values);
      } else {
        const moved = movedRecords();
        for (const recordId of undo.recordIds ?? []) delete moved[recordId];
        runtime.write('contact-record-moves', moved);
        runtime.write(
          'created-contacts',
          runtime.read('created-contacts', [] as ContactSummary[]).filter((person) => person.id !== undo.rightId),
        );
      }
      runtime.write('contact-decisions', {
        ...decisions(),
        [id]: (decisions()[id] ?? []).filter((item) => item.decidedAt !== version.decidedAt),
      });
      return { pending: true };
    },
    setContactKind: (id, kind) => {
      const values = profileChanges();
      values[id] = { ...values[id], kind };
      runtime.write('contact-profiles', values);
      return { pending: true };
    },
    attachIdentity: (id, kind, value) => {
      const values = runtime.read(
        'contact-extra-identities',
        {} as Record<string, Array<{ kind: 'email' | 'phone' | 'handle'; value: string }>>,
      );
      values[id] = [...(values[id] ?? []), { kind, value }];
      runtime.write('contact-extra-identities', values);
      return { contactId: id };
    },
    detachIdentity: (id, identity) => {
      const values = runtime.read(
        'contact-extra-identities',
        {} as Record<string, Array<{ kind: 'email' | 'phone' | 'handle'; value: string }>>,
      );
      values[id] = (values[id] ?? []).filter((item) => item.kind !== identity.kind || item.value !== identity.value);
      runtime.write('contact-extra-identities', values);
      return { contactId: id };
    },
    setIdentityHolders: (identity, holderIds, _label, knownHolders) => {
      const key = `${identity.kind}:${identity.value}`;
      const existing = identityHolders()[key];
      if (knownHolders && existing && JSON.stringify([...existing].sort()) !== JSON.stringify([...knownHolders].sort()))
        throw new Error('The identity holders changed.');
      runtime.write('identity-holders', { ...identityHolders(), [key]: holderIds });
    },
    listContactGroups: () => ({
      groups: activeGroups(),
      nextCursor: null,
      defaults: runtime.read('contact-defaults', DEFAULTS),
      ungrouped: {
        people: contacts().filter((item) => item.kind !== 'service' && !item.groups?.length).length,
        services: contacts().filter((item) => item.kind === 'service' && !item.groups?.length).length,
      },
    }),
    listPeopleFavoritesPage: () => ({
      items: contacts()
        .filter((item) => item.favorite)
        .map((item) => ({ ...item, favoriteOrigins: [{ kind: 'brief' as const }] })),
      total: contacts().filter((item) => item.favorite).length,
      nextCursor: null,
      incompleteSources: [],
    }),
    createContactGroup: (name, level = 'usual') => {
      const value: ContactGroup = {
        id: `sandbox-group-${crypto.randomUUID()}`,
        name,
        rank: groups().length + 1,
        level,
        memberCount: 0,
        relationships: [],
        origin: 'local',
      };
      runtime.write('contact-groups', [...groups(), value]);
      return value;
    },
    renameContactGroup: (id, name) => {
      runtime.write(
        'contact-groups',
        groups().map((group) => (group.id === id ? { ...group, name } : group)),
      );
    },
    deleteContactGroup: (id) => {
      runtime.write(
        'contact-groups',
        groups().filter((group) => group.id !== id),
      );
    },
    setContactGroupLevel: (id, level) => {
      runtime.write(
        'contact-groups',
        groups().map((group) => (group.id === id ? { ...group, level } : group)),
      );
    },
    addContactToGroup: (contactId, groupId) => {
      const values = memberships();
      values[groupId] = [...new Set([...(values[groupId] ?? []), contactId])];
      runtime.write('contact-group-members', values);
    },
    removeContactFromGroup: (contactId, groupId) => {
      const values = memberships();
      values[groupId] = (values[groupId] ?? []).filter((id) => id !== contactId);
      runtime.write('contact-group-members', values);
    },
    updateContactProfile: (id, patch) => {
      const values = profileChanges();
      values[id] = {
        ...values[id],
        ...(patch.name !== undefined && patch.name !== null ? { displayName: patch.name } : {}),
        ...(patch.relationship !== undefined ? { relationship: patch.relationship } : {}),
      };
      runtime.write('contact-profiles', values);
      return { contactId: id };
    },
    resetContactDetails: (id, revision) => {
      if (detail(id)?.detailsRevision !== revision) throw new Error('The Contact changed. Open the dialog again.');
      const values = profileChanges();
      delete values[id];
      runtime.write('contact-profiles', values);
      return { contactId: id, exists: !!detail(id) };
    },
    setContactHidden: (id, hidden) => {
      const values = runtime.read('contact-hidden', {} as Record<string, boolean>);
      values[id] = hidden;
      runtime.write('contact-hidden', values);
      return { contactId: id };
    },
    deleteContact: (id) => {
      runtime.write('deleted-contact-ids', [...new Set([...runtime.read('deleted-contact-ids', [] as string[]), id])]);
      return { contactId: id, exists: false };
    },
    listContactInteractions: (id, options) => {
      let items = interactions(id);
      if (options.sources?.length) items = items.filter((item) => options.sources!.includes(item.source));
      const offset = Number(options.cursor ?? 0) || 0;
      return {
        items: items.slice(offset, offset + options.limit),
        nextCursor: offset + options.limit < items.length ? String(offset + options.limit) : null,
      };
    },
    getContactSourceCounts: (id) => {
      const counts: Record<string, number> = {};
      for (const item of interactions(id)) counts[item.source] = (counts[item.source] ?? 0) + 1;
      return counts;
    },
    getContactInteractionText: (id, recordId) =>
      interactions(id).some((item) => item.recordId === recordId)
        ? {
            text:
              workspace.bodies[recordId] ??
              visibleRecords(workspace, runtime).find((record) => record.id === recordId)?.preview ??
              '',
            bodyStatus: 'ok',
          }
        : null,
    listContactUpcomingEvents: (id, options) => ({
      items: visibleRecords(workspace, runtime)
        .filter(
          (record) =>
            record.when && (record.when.start ?? 0) >= options.now && workspace.recordContacts[record.id]?.includes(id),
        )
        .slice(0, options.limit)
        .map((record) => ({
          recordId: record.id,
          source: record.source as 'apple-calendar' | 'google-calendar',
          accountId: record.accountId!,
          accountLabel: workspace.accounts.find((account) => account.id === record.accountId)?.label ?? '',
          accountEnabled: true,
          accountPhase: 'idle',
          lastError: null,
          title: record.title ?? '',
          start: record.when!.start ?? 0,
          end: record.when!.end ?? 0,
          allDay: record.when!.allDay,
          startDate: record.when!.startDate,
          endDate: record.when!.endDate,
          floating: false,
          location: null,
          attendees: (workspace.recordContacts[record.id] ?? []).flatMap((personId) => {
            const item = found(personId);
            return item ? [item] : [];
          }),
          attendeeParties: [],
        })),
      nextCursor: null,
    }),
    contactReplyChannels: channels,
    setContactReplyChannel: ({ contactId, source, accountId, address, draftRef }) => {
      if (
        !channels(contactId).some(
          (channel) => channel.source === source && channel.accountId === accountId && channel.address === address,
        )
      )
        throw new Error('This Contact reply channel is unavailable.');
      runtime.write('contact-reply-choices', {
        ...runtime.read(
          'contact-reply-choices',
          {} as Record<
            string,
            { source: string; accountId: string; address: string; draftRef: string | null; chosenAt: number }
          >,
        ),
        [contactId]: { source, accountId, address, draftRef, chosenAt: workspace.now },
      });
    },
    clearContactReplyDraft: ({ contactId, source, accountId, draftRef }) => {
      const choices = runtime.read(
        'contact-reply-choices',
        {} as Record<
          string,
          { source: string; accountId: string; address: string; draftRef: string | null; chosenAt: number }
        >,
      );
      const choice = choices[contactId];
      if (choice?.source === source && choice.accountId === accountId && choice.draftRef === draftRef) {
        choices[contactId] = { ...choice, draftRef: null };
        runtime.write('contact-reply-choices', choices);
      }
    },
    contactAskChats: (id) =>
      runtime
        .read('ask-chats', [] as Array<{ chat: { contactId?: string } }>)
        .filter((entry) => entry.chat.contactId === id)
        .map((entry) => entry.chat as never),
    peopleReviewCounts: () => ({
      newSenders: review() ? 1 : 0,
      samePerson: 0,
      suggestedGroups: 0,
      total: review() ? 1 : 0,
      incomplete: false,
    }),
    listPeopleReview: ({ section }) => ({
      items: section === 'new-senders' && review() ? [review()!] : [],
      nextCursor: null,
    }),
    peopleReviewItem: () => review(),
  };
}
