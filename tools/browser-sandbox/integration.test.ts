import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { createRuntime } from './runtime';
import { createSandbox } from './sandbox';
import { sampleQuestions } from './ask';
import { BACKGROUND_READ_REQUEST_NAMES, REQUEST_CHANNELS } from '../../src/shared/web/ipc/channels';

const open = () => createSandbox(createRuntime(null, '/demos/pm/', vi.fn()), 'darwin');

it('keeps the browser entry outside the desktop build', () => {
  const config = readFileSync('electron.vite.config.ts', 'utf8');
  expect(config).not.toMatch(/browser-sandbox/);
  expect(readFileSync('src/renderer/index.html', 'utf8')).not.toContain('browser-sandbox');
});
it('provides each renderer request in the sandbox and the expected reader lanes', () => {
  const { api, handlers } = open();
  const missing = Object.keys(REQUEST_CHANNELS).filter((key) => !(key in handlers));
  expect(missing).toEqual([]);
  for (const name of BACKGROUND_READ_REQUEST_NAMES) expect(typeof api.backgroundReads[name]).toBe('function');
});
it('resolves evidence for all published sample questions and drops removed evidence', async () => {
  const { api, workspace } = open();
  for (const question of sampleQuestions) {
    const result = await api.askSend({ chatId: null, parentMessageId: null, question });
    const chat = await api.getChat(result.chatId);
    expect(chat?.items.length, question).toBeGreaterThan(0);
    for (const item of chat!.items) {
      expect(
        workspace.records.find((r) => r.id === item.contentId),
        item.contentId,
      ).toBeDefined();
      const target = await api.resolveAskThreadTarget({
        chatId: result.chatId,
        itemId: item.id,
        headMessageId: chat!.chat.headMessageId!,
      });
      expect(target.kind).toMatch(/^(thread|content)$/);
      if (target.kind === 'thread' || target.kind === 'content') expect(target.target.recordId).toBe(item.contentId);
    }
  }
  const id = 'sandbox-pricing-anna-email',
    preview = await api.sourceRecordDeletePreview({ recordId: id });
  await api.sourceRecordDelete({ recordId: id, token: preview!.token });
  expect(await api.inspectContent(id)).toBeNull();
});

it('groups work mail, meetings, files and cards under a single provider account', async () => {
  const { api } = open();
  const page = await api.readAccountContent({ brand: 'google', key: 'key:alex@lumen.example', limit: 50 });
  expect(page.state).toBe('available');
  expect(page.members.map((m) => m.source).sort()).toEqual([
    'gmail',
    'google-calendar',
    'google-contacts',
    'google-drive',
  ]);
  expect(page.page.rows.some((r) => r.accountId === 'sandbox-gmail-personal')).toBe(false);
  const cards = await api.listGoogleSourceCards('sandbox-google-contacts', null, 50);
  const id = cards.items[0]!.id;
  expect(await api.getContactForSourceCard(id)).toBe('sandbox-contact-anna');
  await api.deleteSourceData('google-contacts', { accountId: 'sandbox-google-contacts' });
  expect(await api.getGoogleSourceCard('sandbox-google-contacts', id)).toBeNull();
});
it('opens the same pricing attachment in Knowledge and its original email', async () => {
  const { api, workspace } = open(),
    recordId = 'sandbox-pricing-anna-email';
  const attachment = workspace.media[recordId]![0]!;
  const key = { kind: 'attachment' as const, recordId, attachmentId: attachment.id };
  const detail = await api.inspectKnowledgeFile(key);
  expect(detail?.row.title).toBe(attachment.filename);
  expect((await api.resolveKnowledgeAttachment(key))?.recordId).toBe(recordId);
  expect((await api.emailOriginal(recordId))?.html).toContain(workspace.bodies[recordId]);
  const preview = await api.sourceRecordDeletePreview({ recordId });
  await api.sourceRecordDelete({ recordId, token: preview!.token });
  expect(await api.inspectKnowledgeFile(key)).toBeNull();
  expect(await api.emailOriginal(recordId)).toBeNull();
});

it('finds related product records when fixture embeddings are enabled', async () => {
  const { api } = open();
  const request = { query: 'monetization', mode: 'semantic' as const };
  expect((await api.sourceSearch(request)).warning).toBe('model-disabled');
  await api.downloadSourceEmbedding();
  expect((await api.sourceSearchStatus()).semantic).toBe('ready');
  const result = await api.sourceSearch(request);
  expect(result.modeUsed).toBe('semantic');
  expect(result.hits.some((h) => h.recordId === 'sandbox-pricing-drive' && h.matchedBy === 'semantic')).toBe(true);
});

it('links Mia’s new number to the right Contact with the held SMS as evidence', async () => {
  const { api } = open();
  const page = await api.listPeopleReview({ section: 'same-person', limit: 50 });
  const item = page.items[0];
  if (item?.kind !== 'same-person') throw Error('Missing same-person fixture');
  expect(item.suggestion.evidence[0]?.recordId).toBe('sandbox-mia-new-number-imessage');
  const preview = await api.previewContactNameLink(item.contactId, item.target.contactId, item.identity);
  await api.confirmContactNameLink(preview, true);
  expect((await api.peopleReviewCounts()).samePerson).toBe(0);
  expect(
    (await api.listContactInteractions(item.target.contactId, { limit: 50 })).items.some(
      (r) => r.recordId === 'sandbox-mia-new-number-imessage',
    ),
  ).toBe(true);
});
