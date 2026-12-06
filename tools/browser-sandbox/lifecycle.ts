import type { PreviewHandlers } from '../../src/renderer/preview/bridge';
import { resolveAccountGroupMembers, accountGroupKey } from '../../src/shared/web/accountGroups';
import { brandOfSource } from '../../src/shared/web/sourceBrands';
import { INBOX_FEED_SOURCES, type InspectionItem } from '../../src/shared/web/sourceInspection';
import type { RecordPurgeProgress } from '../../src/shared/web/sourceLifecycle';
import { providerAccountKey } from './settings';
import { visibleRecords } from './records';
import type { SandboxWorkspace } from './workspace';
import type { SandboxRuntime } from './runtime';

export function lifecycleHandlers(ws: SandboxWorkspace, rt: SandboxRuntime, api: PreviewHandlers): PreviewHandlers {
  const records = () => visibleRecords(ws, rt);
  const read = (id: string) => records().find((r) => r.id === id);
  const page = (items: InspectionItem[], limit: number, cursor?: string) => {
    const start = Number(cursor) || 0;
    const rows = items.sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
    return {
      rows: rows.slice(start, start + limit),
      nextCursor: start + limit < rows.length ? String(start + limit) : null,
    };
  };
  const inbox = (unread?: boolean) =>
    records().filter((r) => INBOX_FEED_SOURCES.some((s) => s === r.source) && (!unread || r.unread));
  const preview = (id: string) => {
    const r = read(id);
    if (!r) return null;
    return {
      recordId: id,
      token: id + ':1',
      source: r.source,
      versionCount: 1,
      evidenceCount: 0,
      ownedFileCount: 0,
      accountLabel: ws.accounts.find((a) => a.id === r.accountId)?.label ?? null,
    };
  };
  const drive = (id: string) => {
    const r = read(id);
    return r?.source === 'google-drive' ? r : null;
  };
  function indexStatus() {
    const enabled = rt.read('embedding', false);
    return {
      accounts: ws.accounts.flatMap((a) => {
        const n = records().filter((r) => r.accountId === a.id).length;
        return n ? [{ accountId: a.id, source: a.source, documents: n, chunks: n, embedded: enabled ? n : 0 }] : [];
      }),
      indexing: false,
      semantic: enabled ? ('ready' as const) : ('disabled' as const),
    };
  }
  return {
    getStats: async () => ({
      contacts: (await api.listContacts!()).length,
      contactIdentities: (await api.listIdentitiesPage!({ filter: 'all', limit: 100 })).items.length,
      sourceRecords: records().length,
      calendarOccurrences: records().filter((r) => r.source.endsWith('-calendar')).length,
    }),
    sourceSearchPreviewEnabled: () => true,
    sourceSearchStatus: indexStatus,
    sourceSearchRebuild: indexStatus,
    sourceVersionBackfillStatus: () => ({ complete: true, phase: null, examined: records().length, skipped: 0 }),
    emailOriginal: (id) => {
      const r = read(id);
      if (!r || r.id !== 'sandbox-pricing-anna-email') return null;
      const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      return {
        html:
          '<!doctype html><html><body><h2>' +
          escape(r.title ?? 'Q3 pricing') +
          '</h2><p>' +
          escape(ws.bodies[id] ?? r.preview) +
          '</p></body></html>',
        grant: 'sandbox-pricing-email',
        frameName: 'sandbox-original-email',
        inlineAttachmentIds: [],
      };
    },
    inspectInboxContent: async (id) => {
      const detail = await api.inspectContent!(id);
      if (!detail) return { state: 'missing' };
      return INBOX_FEED_SOURCES.some((x) => x === detail.source)
        ? { state: 'available', detail }
        : { state: 'outside', contentAvailable: true };
    },
    listInboxFeed: (req) => page(inbox(req.unread), req.limit, req.cursor),
    listInboxSource: (req) =>
      page(
        inbox(req.unread).filter((r) => r.source === req.source && (!req.accountId || r.accountId === req.accountId)),
        req.limit,
        req.cursor,
      ),
    readAccountContent: async (req) => {
      const accounts = ws.accounts
        .filter((a) => brandOfSource(a.source) === req.brand)
        .map((a) => ({ ...a, accountKey: providerAccountKey(a), accountId: a.id }));
      const selected = resolveAccountGroupMembers(accounts, req.brand, req.key) ?? [];
      const data = records().filter(
        (r) =>
          selected.some((a) => a.id === r.accountId) &&
          (!req.source || req.source === 'all' || r.source === req.source),
      );
      const summaries = (await api.inspectionSummaries!())
        .filter((s) => selected.some((a) => a.id === s.accountId))
        .map((s) => ({ ...s, errorCode: null }));
      const states = rt.read<Record<string, string>>('accountStates', {});
      return {
        state:
          selected.length === 0
            ? 'missing'
            : selected.every((a) => states[a.id] === 'disconnected-retained')
              ? 'retained'
              : 'available',
        accounts: [
          ...new Map(
            accounts.map((a) => {
              const key = accountGroupKey(req.brand, a.source, a.accountKey, a.id);
              return [key, { key, label: a.accountKey.includes('@') ? a.accountKey : a.label }];
            }),
          ).values(),
        ],
        members: selected.map((a) => ({ source: a.source, accountId: a.id })),
        sources: summaries.map((s) => s.source),
        cards: selected.flatMap((a) =>
          a.source === 'apple-contacts' || a.source === 'google-contacts'
            ? [{ source: a.source, accountId: a.id }]
            : [],
        ),
        summaries,
        total: data.length,
        page: page(data, req.limit, req.cursor),
      };
    },
    sourceRecordDeletePreview: ({ recordId }) => preview(recordId),
    sourceRecordDelete: ({ recordId, token }) => {
      const r = read(recordId);
      if (!r || preview(recordId)?.token !== token) throw Error('stale-delete-preview');
      const id = crypto.randomUUID();
      rt.write('removedRecordIds', [...rt.read<string[]>('removedRecordIds', []), recordId]);
      rt.write<RecordPurgeProgress>('purge:' + recordId, {
        jobId: id,
        source: r.source,
        status: 'complete',
        errorCode: null,
      });
      rt.emit('onSourceEvidencePurged', { accountIds: [], recordIds: [recordId] });
      rt.emit('onSourceDataChanged', { accountId: r.accountId ?? '', removal: true, sequence: Date.now() });
      return { id, recordId, epoch: 1 };
    },
    sourceRecordPurgeProgress: ({ recordId }) => rt.read<RecordPurgeProgress | null>('purge:' + recordId, null),
    retrySourceRecordPurge: () => {
      rt.notify('Fixture deletion is complete.');
    },
    onlineDriveSearch: (q) => ({
      status: 'ok',
      hits: records()
        .filter(
          (r) => r.source === 'google-drive' && (r.title + ' ' + r.preview).toLowerCase().includes(q.toLowerCase()),
        )
        .map((r) => ({
          accountId: r.accountId!,
          fileId: r.id,
          recordId: r.id,
          title: r.title ?? 'Document',
          mimeType: 'application/vnd.google-apps.document',
          webViewLink: '#/content/' + r.id,
          ownerNames: r.from ? [r.from] : [],
          modifiedAt: r.timestamp,
        })),
    }),
    resolveDriveHit: (account, id) => (drive(id)?.accountId === account ? id : null),
    cancelDriveHit: () => undefined,
    cancelOnlineDriveSearch: () => undefined,
    drivePreview: (id) => {
      const r = drive(id);
      return r
        ? {
            kind: 'cells',
            grantId: 'a'.repeat(64),
            label: r.title ?? 'Fixture document',
            rows: [[r.title ?? 'Document'], [ws.bodies[id] ?? r.preview]],
          }
        : { kind: 'unavailable', reason: 'Fixture removed' };
    },
    sourceSearch: async (req) => {
      const k = req.k ?? 8,
        modeRequested = req.mode ?? 'hybrid';
      const modeUsed = rt.read('embedding', false) ? modeRequested : 'lexical';
      const lexical = (await api.search!(req.query, { perGroupLimit: k })).sourceHits ?? [];
      // The same curated subject vocabulary powers every static build without downloading a model.
      const conceptsByTerm: Array<[RegExp, string]> = [
        [/pricing|monetization|subscription|paid tier/i, 'pricing'],
        [/rollback|reliability|deployment|migration/i, 'migration'],
        [/refund|retention|renewal/i, 'renewal'],
        [/activation|conversion|onboarding/i, 'onboarding'],
      ];
      const concept = conceptsByTerm.find(([term]) => term.test(req.query))?.[1];
      const related =
        modeUsed !== 'lexical' && typeof concept === 'string'
          ? ((await api.search!(concept, { perGroupLimit: k })).sourceHits ?? [])
          : [];
      const keywords = new Set(lexical.map((h) => h.recordId));
      const concepts = new Set(related.map((h) => h.recordId));
      const candidates =
        modeUsed === 'lexical'
          ? lexical
          : modeUsed === 'semantic'
            ? related
            : [...lexical, ...related.filter((h) => !keywords.has(h.recordId))];
      return {
        hits: candidates.slice(0, k).map((h) => ({
          ...h,
          matchedBy:
            modeUsed === 'lexical' || !concepts.has(h.recordId)
              ? ('lexical' as const)
              : modeUsed === 'hybrid' && keywords.has(h.recordId)
                ? ('semantic+lexical' as const)
                : ('semantic' as const),
        })),
        modeRequested,
        modeUsed,
        indexing: false,
        ...(modeRequested !== modeUsed ? { warning: 'model-disabled' as const } : {}),
      };
    },
    cancelSourceSearch: () => undefined,
    releaseDrivePreview: () => undefined,
    releaseEmailOriginal: () => undefined,
  };
}
