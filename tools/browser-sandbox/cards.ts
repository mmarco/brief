import type { PreviewHandlers } from '../../src/renderer/preview/bridge';
import type { SandboxRuntime } from './runtime';
import type { SandboxWorkspace } from './workspace';

export function sourceCards(ws: SandboxWorkspace, rt: SandboxRuntime): PreviewHandlers {
  const cards = () =>
    ws.sourceCards.filter(
      (c) =>
        !rt.read<string[]>('removedAccountIds', []).includes(c.accountId) &&
        !rt.read<string[]>('removedRecordIds', []).includes(c.id),
    );
  const person = (id: string) => ws.contacts.find((c) => c.id === id)!;
  function summary(c: SandboxWorkspace['sourceCards'][number]) {
    return {
      id: c.id,
      nativeKey: c.id,
      accountId: c.accountId,
      displayName: person(c.contactId).displayName,
      modifiedAt: ws.now,
    };
  }
  function identifiers(id: string) {
    const value = person(id).displayName.split(' ')[0]!.toLowerCase() + '@lumen.example';
    return [{ kind: 'email' as const, value, normalizedValue: value, label: 'Work' }];
  }
  function page<T>(items: T[], cursor: string | null, limit: number) {
    const start = Number(cursor) || 0;
    return {
      items: items.slice(start, start + limit),
      nextCursor: start + limit < items.length ? String(start + limit) : null,
    };
  }
  return {
    listAppleSourceCards: (cursor, limit, account) =>
      page(
        cards()
          .filter((c) => c.source === 'apple-contacts' && (!account || c.accountId === account))
          .map(summary),
        cursor,
        limit,
      ),
    getAppleSourceCard: (id, account) => {
      const c = cards().find(
        (c) => c.source === 'apple-contacts' && c.id === id && (!account || c.accountId === account),
      );
      return c
        ? {
            ...summary(c),
            card: {
              source: 'apple-contacts',
              identifiers: identifiers(c.contactId),
              fields: { organization: '', jobTitle: '', birthday: null, postalAddresses: [], urls: [] },
            },
          }
        : null;
    },
    googleCardAccounts: () =>
      ws.accounts
        .filter((a) => a.source === 'google-contacts')
        .map((a) => ({
          accountId: a.id,
          accountLabel: a.label,
          count: cards().filter((c) => c.accountId === a.id).length,
          enabled: (rt.read<Record<string, string>>('accountStates', {})[a.id] ?? 'connected') === 'connected',
          importStatus: 'completed',
          lastSuccessAt: ws.now,
          removalCoverage: 'verified',
          lastError: null,
        })),
    listGoogleSourceCards: (account, cursor, limit) =>
      page(
        cards()
          .filter((c) => c.source === 'google-contacts' && c.accountId === account)
          .map(summary),
        cursor,
        limit,
      ),
    getGoogleSourceCard: (account, id) => {
      const c = cards().find((c) => c.source === 'google-contacts' && c.id === id && c.accountId === account);
      return c
        ? {
            ...summary(c),
            card: {
              source: 'google-contacts',
              identifiers: identifiers(c.contactId),
              fields: { organizations: [{ name: 'Lumen', title: person(c.contactId).relationship ?? '' }] },
              metadata: {},
            },
          }
        : null;
    },
    getContactForSourceCard: (id) => {
      const c = cards().find((c) => c.id === id);
      if (!c) return null;
      const resolved = rt.read<Record<string, string>>('contact-aliases', {})[c.contactId] ?? c.contactId;
      return rt.read<string[]>('deleted-contact-ids', []).includes(resolved) ? null : resolved;
    },
  };
}
