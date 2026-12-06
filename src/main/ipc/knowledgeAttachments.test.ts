import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../../db';
import { seedRecord } from '../../db/rag/testing';
import { listKnowledge } from '../../db/knowledge/knowledgeReads';
import { setAccountKind, setAccountMode } from '../../db/accountMode';
import { createKnowledgeAttachmentActivation } from './knowledgeAttachments';
import { createKnowledgeIpc } from './knowledge';
import { inProcessReader } from './testing/reader';
import { KNOWLEDGE_SCHEMA } from '../../shared/web/ipc/knowledgeSchema';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

function seed() {
  const row = seedRecord(db, 'gmail', 'email', {
    edit: (p) => {
      if (p.source !== 'gmail') return;
      p.attachments = ['1', '2'].map((partKey) => ({
        partKey,
        attachmentId: 'file-' + partKey,
        filename: partKey + '.pdf',
        mimeType: 'application/pdf',
        disposition: 'attachment',
        contentId: null,
        size: 1024,
        bodyFormat: null,
        charset: null,
        inlineData: null,
      }));
    },
  });
  db.prepare('UPDATE source_connections SET enabled=1 WHERE account_id=?').run(row.account_id);
  const key = listKnowledge(db, { view: 'attachments', sort: 'name' }).rows[0]?.key;
  if (key?.kind !== 'attachment') throw new Error('Fixture attachment missing');
  return { row, key };
}

describe('Knowledge attachment activation', () => {
  it('requests only the selected missing file and reuses its pending transfer', async () => {
    const { key } = seed();
    const state = db.prepare('UPDATE gmail_attachment_downloads SET state=? WHERE attachment_id=?');
    state.run('missing', key.attachmentId);
    const effect = vi.fn(async () => {
      await Promise.resolve();
      state.run('pending', key.attachmentId);
    });
    const activate = createKnowledgeAttachmentActivation(() => db, effect);
    await Promise.all([activate(key), activate(key)]);
    await activate(key);
    expect(effect.mock.calls).toEqual([[key.attachmentId, 'retry']]);
  });

  it('refuses mismatched, already local, or hidden file ids', async () => {
    const { row, key } = seed();
    const effect = vi.fn(async () => undefined);
    const activate = createKnowledgeAttachmentActivation(() => db, effect);
    await activate({ ...key, recordId: 'other' });
    db.prepare("UPDATE gmail_attachment_downloads SET state='downloaded' WHERE attachment_id=?").run(key.attachmentId);
    await activate(key);
    setAccountKind(db, row.account_id, 'personal');
    setAccountMode(db, 'work');
    await activate(key);
    expect(effect).not.toHaveBeenCalled();
  });

  it('keeps a disconnected message available without starting acquisition', async () => {
    const { row, key } = seed();
    db.prepare('UPDATE source_connections SET enabled=0 WHERE account_id=?').run(row.account_id);
    const effect = vi.fn(async () => undefined);
    await createKnowledgeAttachmentActivation(() => db, effect)(key);
    expect(effect).not.toHaveBeenCalled();
  });

  it('honors a new click after the same file transfer fails', async () => {
    const { key } = seed();
    const state = db.prepare('UPDATE gmail_attachment_downloads SET state=? WHERE attachment_id=?');
    const effect = vi.fn(async () => {
      state.run('pending', key.attachmentId);
    });
    const activate = createKnowledgeAttachmentActivation(() => db, effect);
    state.run('failed', key.attachmentId);
    await activate(key);
    await activate(key);
    state.run('failed', key.attachmentId);
    await activate(key);
    expect(effect.mock.calls).toEqual([
      [key.attachmentId, 'retry'],
      [key.attachmentId, 'retry'],
    ]);
  });
});

describe('Knowledge cached attachment verification', () => {
  function handlers(verifyFiles: Parameters<typeof createKnowledgeIpc>[0]['verifyFiles']) {
    const requestAttachment = vi.fn(async () => undefined);
    const ipc = createKnowledgeIpc({
      db: () => db,
      media: {} as Parameters<typeof createKnowledgeIpc>[0]['media'],
      senderCheck: { rendererUrl: () => null, isBriefWindow: () => false },
      reader: () => inProcessReader(() => db),
      retrieval: () => undefined,
      backfill: () => {
        throw new Error('unexpected file worker');
      },
      detail: (d) => d,
      messageDetail: (d) => d,
      verifyFiles,
      requestAttachment,
      chooseFiles: async () => [],
      chooseExport: async () => null,
      reveal: vi.fn(),
      openPdf: vi.fn(),
      closePdf: vi.fn(),
      announce: vi.fn(),
    });
    return { ipc, requestAttachment };
  }

  it('returns an exact selection that the strict history request accepts', async () => {
    const { key } = seed();
    const { ipc } = handlers(async () => {});
    const selection = await ipc.resolveKnowledgeAttachment({} as never, key);
    expect(KNOWLEDGE_SCHEMA.selection.parse(selection)).toMatchObject({ recordId: key.recordId });
    const history = await ipc.knowledgeEmailHistory({} as never, key, selection!, { limit: 25 });
    expect(history.rows.map((row) => row.id)).toContain(key.recordId);
  });

  it('checks the exact cached file and retries if verification finds the copy missing', async () => {
    const { key } = seed();
    const state = db.prepare('UPDATE gmail_attachment_downloads SET state=? WHERE attachment_id=?');
    state.run('downloaded', key.attachmentId);
    const { ipc, requestAttachment } = handlers(async (_db, detail, id) => {
      expect(detail.id).toBe(key.recordId);
      expect(id).toBe(key.attachmentId);
      state.run('missing', id);
    });
    await ipc.activateKnowledgeAttachment({} as never, key);
    expect(requestAttachment.mock.calls).toEqual([[{}, key.attachmentId, 'retry']]);
  });

  it('rejects an old verification result after the account leaves the mode', async () => {
    const { row, key } = seed();
    const state = db.prepare('UPDATE gmail_attachment_downloads SET state=? WHERE attachment_id=?');
    state.run('downloaded', key.attachmentId);
    setAccountKind(db, row.account_id, 'personal');
    const { ipc, requestAttachment } = handlers(async () => {
      state.run('missing', key.attachmentId);
      setAccountMode(db, 'work');
    });
    await expect(ipc.activateKnowledgeAttachment({} as never, key)).rejects.toThrow('knowledge-origin-unavailable');
    expect(requestAttachment).not.toHaveBeenCalled();
  });
});
