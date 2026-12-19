import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEmailComposeBindings } from '../emailComposeBindings';
import { createContentIpc } from '../ipc/content';
import { open } from '../../db';
import { activateAccount } from '../../db/source/sourceRepositoryHelpers';
import { createEmailDraft } from '../../db/email-compose/drafts';
import { setSourceEnabled } from '../../db/source/sourceAccounts';
import { seedRecord } from '../../db/rag/testing';
import { registered } from '../ipc/testing/registered';
import { inProcessReader } from '../ipc/testing/reader';

afterEach(() => vi.restoreAllMocks());

it('rejects an Apple Mail provider on an unsupported platform before any account lookup', async () => {
  const root = mkdtempSync(join(tmpdir(), 'brief-platform-compose-'));
  const database = open(':memory:');
  try {
    const active = activateAccount(database, 'apple-mail', 'fixture@example.test', null, 'unavailable');
    const draft = createEmailDraft(database, {
      accountId: active.account.id,
      provider: 'apple-mail',
      generation: active.connection.generation,
      kind: 'new',
      fields: { to: 'other@example.test', cc: '', bcc: '', subject: 'Fixture', markdown: 'Fixture' },
      now: 1,
    });
    const db = vi.fn(() => database);
    const bindings = createEmailComposeBindings({
      platform: 'win32',
      db,
      profileRoot: root,
      markup: { import: vi.fn(), render: vi.fn(), shape: vi.fn() },
      changed: vi.fn(),
    });
    const ports = bindings.providers({
      stageComposeFiles: vi.fn(),
      resolveComposeFiles: vi.fn(),
      releaseComposeFiles: vi.fn(),
    });
    await expect(ports.providerFor(draft, draft, new AbortController().signal)).rejects.toThrow(
      'source-platform-unsupported',
    );
    expect(db).not.toHaveBeenCalled();
  } finally {
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('refuses Apple attachment retry before changing held copy state or starting acquisition', async () => {
  const db = open(':memory:');
  try {
    const record = seedRecord(db, 'imessage', 'platform-file', {
      edit(payload) {
        if (payload.source === 'imessage')
          payload.attachments = [
            {
              key: 'photo',
              filename: 'photo.png',
              transferName: 'photo.png',
              uti: null,
              mimeType: 'image/png',
              size: 12,
              sticker: false,
              originalPath: '/fixture/photo.png',
              missing: false,
            },
          ];
      },
    });
    setSourceEnabled(db, record.account_id, true);
    const row = db.prepare('SELECT id FROM imessage_attachments WHERE record_id=?').get(record.id) as { id: string };
    db.prepare("UPDATE imessage_attachment_copies SET state='failed' WHERE attachment_id=?").run(row.id);
    const retry = vi.fn();
    const handlers = createContentIpc({
      platform: 'win32',
      db: () => db,
      reader: () => inProcessReader(() => db),
      filesRoot: () => '/unused',
      reveal: vi.fn(),
      summary: (value) => value,
      retry: { appleMail: retry, imessage: retry, gmail: retry, outlookMail: retry, whatsapp: retry, slack: retry },
    });
    const invoke = registered(handlers, 'win32');
    await expect(invoke('attachmentAction', row.id, 'retry')).rejects.toThrow('source-platform-unsupported');
    expect(retry).not.toHaveBeenCalled();
    expect(db.prepare('SELECT state FROM imessage_attachment_copies WHERE attachment_id=?').get(row.id)).toEqual({
      state: 'failed',
    });
    const detail = await invoke<{ source: string }>('inspectContent', record.id);
    expect(detail.source).toBe('imessage');
  } finally {
    db.close();
  }
});
