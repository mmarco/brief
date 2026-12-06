import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { safeLoadNative } from '../sources/apple-contacts/module';
import { safeLoadCalendarNative } from '../sources/apple-calendar/module';
import { createEmailComposeBindings } from '../emailComposeBindings';
import { createContentIpc } from '../ipc/content';
import { open } from '../../db';
import { activateAccount } from '../../db/source/sourceRepositoryHelpers';
import { createEmailDraft } from '../../db/email-compose/drafts';
import { setSourceEnabled } from '../../db/source/sourceAccounts';
import { seedRecord } from '../../db/rag/testing';
import { registered } from '../ipc/testing/registered';
import { inProcessReader } from '../ipc/testing/reader';

const loaders = vi.hoisted(() => ({
  contacts: vi.fn(() => {
    throw new Error('native loader entered');
  }),
  calendar: vi.fn(() => {
    throw new Error('native loader entered');
  }),
}));
vi.mock('../../connectors/apple-contacts/native/index.js', () => ({ loadNative: loaders.contacts }));
vi.mock('../../connectors/apple-calendar/native/index.js', () => ({ loadNative: loaders.calendar }));
afterEach(() => vi.restoreAllMocks());

it('never enters raw native loaders on Windows, including optional caches and fixture switches', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  expect(safeLoadNative('win32')).toBeNull();
  expect(safeLoadCalendarNative('win32')).toBeNull();
  expect(loaders.contacts).not.toHaveBeenCalled();
  expect(loaders.calendar).not.toHaveBeenCalled();
  warn.mockRestore();
});

it('rejects an Apple Mail provider before QA authorization, account lookup or native automation', async () => {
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
      markup: { import: vi.fn(), render: vi.fn() },
      outlookWrite: { ensureMailWrite: vi.fn(), mailWriteStatus: vi.fn() },
      googleConsent: vi.fn(),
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
