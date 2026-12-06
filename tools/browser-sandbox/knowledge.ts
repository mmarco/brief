import type { PreviewHandlers } from '../../src/renderer/preview/bridge';
import type {
  KnowledgeFileKey,
  KnowledgeKey,
  KnowledgePdfBounds,
  KnowledgePdfPosition,
  KnowledgeRow,
} from '../../src/shared/web/knowledge';
import type { SandboxWorkspace } from './workspace';
import type { SandboxRuntime } from './runtime';
import pdf from './assets/pricing-decision.pdf?url';
import diagram from './assets/rollout.svg?url';

const pdfId = 'a5c24856-0dd7-4085-93cc-38f57cde2431';
const imageId = '79aab592-3739-465f-a227-36e62f2f6501';
const keyOf = (k: KnowledgeKey) => JSON.stringify(k);
export function knowledgeHandlers(ws: SandboxWorkspace, rt: SandboxRuntime, domain: PreviewHandlers): PreviewHandlers {
  const baseline: KnowledgeRow[] = [
    {
      key: { kind: 'added', id: pdfId },
      title: 'Q3 pricing decision.pdf',
      source: 'added',
      accountId: null,
      accountLabel: null,
      timestamp: ws.now,
      from: null,
      detail: 'Product council decision memo',
      fileType: 'document',
      availability: 'local',
      starred: false,
      sizeBytes: null,
    },
  ];
  const added = () => rt.read('knowledgeFiles', baseline);
  const stars = () => rt.read<Record<string, boolean>>('knowledgeStars', {});
  const visible = () =>
    ws.records.filter(
      (r) =>
        !rt.read<string[]>('removedRecordIds', []).includes(r.id) &&
        !rt.read<string[]>('removedAccountIds', []).includes(r.accountId ?? ''),
    );
  function rows(): KnowledgeRow[] {
    const result = visible()
      .filter((r) => ['apple-notes', 'obsidian', 'google-drive'].includes(r.source))
      .map((r): KnowledgeRow => ({
        key: { kind: r.source === 'google-drive' ? 'drive' : 'note', recordId: r.id },
        source: r.source,
        title: r.title ?? 'Note',
        accountId: r.accountId,
        accountLabel: ws.accounts.find((a) => a.id === r.accountId)?.label ?? null,
        timestamp: r.timestamp,
        from: r.from ?? null,
        detail: r.preview,
        fileType: r.source === 'google-drive' ? 'document' : 'note',
        availability: r.source === 'google-drive' ? 'online' : 'local',
        starred: false,
        sizeBytes: null,
      }));
    for (const record of visible())
      for (const file of ws.media[record.id] ?? [])
        result.push({
          key: { kind: 'attachment', recordId: record.id, attachmentId: file.id },
          title: file.filename,
          source: record.source,
          accountId: record.accountId,
          accountLabel: ws.accounts.find((a) => a.id === record.accountId)?.label ?? null,
          timestamp: record.timestamp,
          from: record.from ?? null,
          detail: record.title,
          fileType: file.mimeType.startsWith('image/') ? 'image' : 'document',
          availability: 'local',
          starred: false,
          sizeBytes: null,
        });
    return [...result, ...added()].map((r) => ({ ...r, starred: stars()[keyOf(r.key)] ?? false }));
  }
  const row = (k: KnowledgeKey) => rows().find((r) => keyOf(k) === keyOf(r.key));
  const leases = new Map<string, { frame: HTMLIFrameElement; position: KnowledgePdfPosition | null }>();
  function position(lease: string, bounds: KnowledgePdfBounds | null) {
    const frame = leases.get(lease)?.frame;
    if (!frame) return;
    frame.hidden = !bounds;
    if (bounds)
      Object.assign(frame.style, {
        left: bounds.x + 'px',
        top: bounds.y + 'px',
        width: bounds.width + 'px',
        height: bounds.height + 'px',
      });
  }
  const kind = (k: KnowledgeFileKey) => (row(k)?.fileType === 'image' ? 'image' : 'pdf');
  return {
    listKnowledge: (req) => {
      const items = rows().filter(
        (r) =>
          (req.view === 'all' ||
            (req.view === 'attachments'
              ? r.key.kind === 'attachment'
              : req.view === 'notes'
                ? r.fileType === 'note'
                : r.key.kind === 'drive' || r.key.kind === 'added')) &&
          (!req.starred || r.starred) &&
          (!req.fileType || r.fileType === req.fileType) &&
          (!req.source || r.source === req.source) &&
          (!req.accountId || r.accountId === req.accountId) &&
          (!req.availability || r.availability === req.availability) &&
          (!req.since || (r.timestamp ?? 0) >= req.since) &&
          (!req.until || (r.timestamp ?? 0) <= req.until) &&
          (!req.from || (r.from ?? '').toLowerCase().includes(req.from.toLowerCase())) &&
          (!req.q || (r.title + ' ' + r.detail).toLowerCase().includes(req.q.toLowerCase())),
      );
      items.sort((a, b) =>
        req.sort === 'name'
          ? a.title.localeCompare(b.title)
          : ((a.timestamp ?? 0) - (b.timestamp ?? 0)) * (req.sort === 'recent' ? -1 : 1),
      );
      const start = Number(req.cursor) || 0,
        end = start + (req.limit ?? 50);
      return {
        rows: items.slice(start, end),
        nextCursor: end < items.length ? String(end) : null,
        generation: 'sandbox',
        total: items.length,
      };
    },
    knowledgeSources: () =>
      rows()
        .filter((r, i, all) => all.findIndex((x) => x.accountId === r.accountId && x.source === r.source) === i)
        .map((r) => ({
          source: r.source,
          accountId: r.accountId,
          label: r.accountLabel ?? 'Added files',
          count: rows().filter((x) => x.accountId === r.accountId && x.source === r.source).length,
          status: null,
          checkedAt: ws.now,
        })),
    setKnowledgeStar: (k, on) => {
      rt.write('knowledgeStars', { ...stars(), [keyOf(k)]: on });
    },
    inspectKnowledge: (k) => domain.inspectContent!(k.recordId),
    inspectKnowledgeFile: (k) => {
      const r = row(k);
      return r
        ? {
            row: r,
            mime: kind(k) === 'pdf' ? 'application/pdf' : 'image/svg+xml',
            state: 'local',
            reason: null,
            progress: null,
            actions: [
              ...(kind(k) === 'pdf' ? ['open-pdf' as const] : []),
              'reveal',
              'save',
              ...(k.kind === 'added' ? ['remove' as const] : []),
            ],
            origin:
              k.kind === 'attachment'
                ? { subject: r.detail ?? r.title, sender: r.from, accountLabel: r.accountLabel, timestamp: r.timestamp }
                : null,
            pdf: kind(k) === 'pdf',
            version: '1',
          }
        : null;
    },
    knowledgeAddFiles: () => {
      const files = added();
      if (!files.some((r) => r.key.kind === 'added' && r.key.id === imageId))
        rt.write('knowledgeFiles', [
          ...files,
          {
            ...baseline[0]!,
            key: { kind: 'added', id: imageId },
            title: 'Migration release gate.svg',
            detail: 'Product team release checklist',
            fileType: 'image',
          },
        ]);
      rt.notify('Added a fixture file from the simulated picker.');
      return [{ id: imageId, name: 'Migration release gate.svg' }];
    },
    knowledgeFileAction: (k, act) => {
      if (!row(k)) throw Error('File unavailable');
      if (act === 'remove' && k.kind === 'added')
        rt.write(
          'knowledgeFiles',
          added().filter((r) => keyOf(r.key) !== keyOf(k)),
        );
      else if (act === 'open-pdf') window.open(pdf, '_blank', 'noopener');
      else rt.notify('Simulated file action: ' + act);
    },
    knowledgeImage: (k) => (k.id === imageId && row(k) ? { grantId: 'fixture-image', url: diagram } : null),
    openKnowledgeFilePreview: (key, bounds, saved, lease) => {
      if (!row(key) || kind(key) !== 'pdf') throw Error('File unavailable');
      const frame = document.createElement('iframe');
      frame.title = 'Pricing decision PDF';
      frame.src = pdf + (saved ? '#page=' + saved.page : '');
      frame.style.cssText = 'position:fixed;border:0;z-index:2';
      document.body.append(frame);
      leases.set(lease, { frame, position: saved });
      position(lease, bounds);
      queueMicrotask(() => {
        if (leases.has(lease))
          rt.emit('onKnowledgeFilePreviewChanged', { leaseId: lease, phase: 'ready', position: saved });
      });
      return lease;
    },
    updateKnowledgeFilePreview: position,
    closeKnowledgeFilePreview: (lease) => {
      const item = leases.get(lease);
      item?.frame.remove();
      leases.delete(lease);
      return item?.position ?? null;
    },
    resolveKnowledgeAttachment: (k) => {
      const r = ws.conversations.find((c) => c.key === ws.recordConversationKeys[k.recordId]);
      return r && row(k)
        ? {
            recordId: k.recordId,
            key: r.key,
            conversation: r.conversation,
            accountLabel: r.representative.from ?? 'Product',
          }
        : null;
    },
    knowledgeEmailHistory: (k, _s, req) => domain.inboxEmailHistory!({ ...req, recordId: k.recordId, scope: {} }),
    knowledgeAttachmentDetail: (k, id) =>
      row(k) && ws.recordConversationKeys[id] === ws.recordConversationKeys[k.recordId]
        ? domain.inspectContent!(id)
        : null,
    activateKnowledgeAttachment: (k) => {
      if (!row(k)) throw Error('File unavailable');
      rt.notify('Opened fixture attachment.');
    },
  };
}
