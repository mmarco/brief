/**
 * The reaction journal loads in any import order (add-emoji-reactions-and-picker, final review F12). The Electron build
 * once failed with "Cannot access 'SLACK_CHAT' before initialization" when the chat modules loaded first, and the unit
 * tests did not see it. Each case loads one entry module first in a fresh module graph, then reads a reaction target.
 */
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => vi.resetModules());

// Value: protects=the journal's reaction target reads its message tables in every import order, so an import-order
// regression fails in Vitest and not only in the Electron build; fails_when=reactionRequests reads a chat module's
// constant during an import cycle; why_new=final review F12 (group 7 per-task review); seam=none
it.each([
  ['the Contact history read', '../contacts/contactRelations'],
  ['the Contact labels', '../contacts/recordContacts'],
  ['the Slack chat read', '../chat/chatSlack'],
  ['the WhatsApp chat read', '../chat/chatWhatsapp'],
  ['the chat adapters', '../chat/adapters/index'],
])('reads a reaction target after %s loads first', async (_label, entry) => {
  await import(entry);
  const { reactionTarget } = await import('./reactionRequests');
  const { open } = await import('../index');
  const { seedRecord } = await import('../rag/testing');
  const db = open(':memory:');
  try {
    const slack = seedRecord(db, 'slack', 'slack-message');
    const whatsapp = seedRecord(db, 'whatsapp', 'whatsapp-message');
    expect(reactionTarget(db, slack.id)).toMatchObject({ recordId: slack.id, source: 'slack', live: true });
    // Without its message row a record is not live: this needs the Slack message table, read through its marks.
    db.prepare('DELETE FROM slack_messages WHERE record_id=?').run(slack.id);
    expect(reactionTarget(db, slack.id)).toMatchObject({ source: 'slack', live: false });
    db.prepare('UPDATE whatsapp_messages SET deleted_at=1,deletion_reason=? WHERE record_id=?').run(
      'sender-deleted',
      whatsapp.id,
    );
    expect(reactionTarget(db, whatsapp.id)).toMatchObject({ source: 'whatsapp', live: false });
  } finally {
    db.close();
  }
});
