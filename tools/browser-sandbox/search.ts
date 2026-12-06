import type { PreviewHandlers } from '../../src/renderer/preview/bridge';
import { countsByGroup, groupOfSource, groupSources } from '../../src/shared/web/searchGroups';
import { CURRENT_SOURCE_STATUS } from '../../src/shared/web/sourceLifecycle';
import type { SearchHit, SearchResults } from '../../src/shared/web/types/search';
import { visibleRecords } from './records';
import type { SandboxRuntime } from './runtime';
import type { SandboxWorkspace } from './workspace';

function terms(query: string): string[] {
  return (
    query
      .toLocaleLowerCase()
      .normalize('NFKD')
      .replace(/\p{Diacritic}/gu, '')
      .match(/[a-z0-9]+/g) ?? []
  );
}

function matching(workspace: SandboxWorkspace, runtime: SandboxRuntime, query: string, contactId?: string) {
  const needles = terms(query);
  const aliases = runtime.read('contact-aliases', {} as Record<string, string>);
  const moved = runtime.read('contact-record-moves', {} as Record<string, string>);
  const sentContacts = runtime.read('sent-record-contacts', {} as Record<string, string[]>);
  const profiles = runtime.read(
    'contact-profiles',
    {} as Record<string, { displayName?: string; relationship?: string | null }>,
  );
  const removedContacts = new Set(runtime.read('deleted-contact-ids', [] as string[]));
  const allPeople = [...workspace.contacts, ...runtime.read('created-contacts', [] as typeof workspace.contacts)]
    .filter((person) => !aliases[person.id] && !removedContacts.has(person.id))
    .map((person) => ({ ...person, ...profiles[person.id] }));
  const people = allPeople.filter(
    (contact) =>
      needles.length > 0 &&
      needles.every((term) =>
        terms(`${contact.displayName} ${contact.relationship ?? ''}`).some((word) => word.includes(term)),
      ),
  );
  const records = visibleRecords(workspace, runtime).filter((record) => {
    const related = moved[record.id]
      ? [moved[record.id]]
      : (
          sentContacts[record.id] ??
          workspace.recordContacts[record.id] ??
          [record.who?.contact?.id].filter((id): id is string => !!id)
        ).map((id) => aliases[id] ?? id);
    if (contactId && !related.includes(contactId)) return false;
    if (needles.length === 0) return false;
    const text =
      `${record.title ?? ''} ${record.preview} ${workspace.bodies[record.id] ?? ''} ${related.map((id) => allPeople.find((contact) => contact.id === id)?.displayName ?? '').join(' ')}`.toLowerCase();
    return needles.every((term) => text.includes(term));
  });
  return { people, records };
}

function hit(
  workspace: SandboxWorkspace,
  runtime: SandboxRuntime,
  record: ReturnType<typeof matching>['records'][number],
  query: string,
): SearchHit {
  const participants = (
    runtime.read('sent-record-contacts', {} as Record<string, string[]>)[record.id] ??
    workspace.recordContacts[record.id] ??
    []
  ).flatMap((id) => {
    const contact = workspace.contacts.find((item) => item.id === id);
    return contact ? [contact.displayName] : [];
  });
  const titleMatch = (record.title ?? '').toLowerCase().includes(query.toLowerCase());
  return {
    recordId: record.id,
    accountId: record.accountId ?? '',
    source: record.source,
    kind: 'content',
    revision: 1,
    version: null,
    sourceStatus: CURRENT_SOURCE_STATUS,
    title: record.title,
    timestamp: record.timestamp,
    context: record.context,
    bodyStatus: 'ok',
    allDay: record.when?.allDay ?? false,
    snippet: record.preview.slice(0, 300),
    score: titleMatch ? 2 : 1,
    matchedBy: 'lexical',
    excerpt: record.preview.slice(0, 300),
    place: {
      sender: record.from ? { self: record.from === 'Me', name: record.from } : null,
      where: {
        kind: 'label',
        label:
          record.label ?? workspace.accounts.find((account) => account.id === record.accountId)?.label ?? record.source,
      },
      people: participants.length ? { names: participants.slice(0, 3), total: participants.length } : null,
    },
  };
}

export function createSearchHandlers(workspace: SandboxWorkspace, runtime: SandboxRuntime): PreviewHandlers {
  return {
    search: (query, options): SearchResults => {
      const { people, records } = matching(workspace, runtime, query, options?.contactId);
      const sources = options?.group ? groupSources(options.group) : null;
      const filtered = sources ? records.filter((record) => sources.includes(record.source)) : records;
      const hits = filtered
        .map((record) => hit(workspace, runtime, record, query))
        .sort((a, b) => b.score - a.score || (b.timestamp ?? 0) - (a.timestamp ?? 0));
      const limit = options?.perGroupLimit ?? 8;
      const sourceHits =
        options?.group && options.group !== 'all'
          ? hits.slice(0, limit)
          : hits.filter(
              (item, index) =>
                hits.slice(0, index).filter((prior) => groupOfSource(prior.source) === groupOfSource(item.source))
                  .length < limit,
            );
      return { contacts: options?.contactId ? [] : people, contentStatus: 'ok', sourceHits };
    },
    searchCounts: (query, contactId) => {
      const bySource: Record<string, number> = {};
      for (const record of matching(workspace, runtime, query, contactId).records)
        bySource[record.source] = (bySource[record.source] ?? 0) + 1;
      return { ...countsByGroup(bySource), indexing: false };
    },
    cancelOnlineDriveSearch: () => undefined,
  };
}
