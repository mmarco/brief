import { expect, it } from 'vitest';
import { createPreviewBridge } from '../bridge';
import { teamsOutboxPreviewHandlers } from './teamsOutbox';

it('keeps the two draft destinations and their held messages distinct', async () => {
  const api = createPreviewBridge(teamsOutboxPreviewHandlers('uncertain')).api;
  const page = await api.inboxDrafts({ choice: { kind: 'all' }, limit: 25 });
  expect(page.rows.map((row) => row.to)).toEqual(['Launch · Thread', 'Jonas Berg']);
  const launch = await api.readTeamsView({ account: 'preview-teams', conversation: 'preview-launch', direct: true });
  expect(launch.messages.map((message) => message.body)).toContain('@Alex, can you also update the calendar invite?');
  const jonas = await api.readTeamsView({ account: 'preview-teams', conversation: 'preview-jonas', direct: true });
  expect(jonas.messages.map((message) => message.author)).toEqual(['Jonas Berg']);
});

it('shows two distinct sent examples with their actual send times', async () => {
  const api = createPreviewBridge(teamsOutboxPreviewHandlers('sent')).api;
  const page = await api.inboxSent({ choice: { kind: 'all' }, limit: 25 });
  expect(page.rows).toHaveLength(2);
  expect(page.rows[0]?.timestamp).not.toBe(page.rows[1]?.timestamp);
});

it('opens a Teams draft row by its id as the chat draft of its destination', async () => {
  const api = createPreviewBridge(teamsOutboxPreviewHandlers('uncertain')).api;
  const page = await api.inboxDrafts({ choice: { kind: 'all' }, limit: 25 });
  const drafts = await Promise.all(page.rows.map((row) => api.chatDraft(row.draftId!)));
  expect(drafts.map((draft) => [draft?.source, draft?.nativeConversationId, draft?.parentId, draft?.body])).toEqual([
    ['teams', 'preview-launch', 'preview-post', 'Yes, I’ll move it to Thursday morning.'],
    ['teams', 'preview-jonas', null, 'I’ll check the launch guide.'],
  ]);
});
