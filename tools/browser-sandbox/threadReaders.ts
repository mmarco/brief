import type { PreviewHandlers } from '../../src/renderer/preview/bridge';
import type { AskThreadSelection } from '../../src/shared/web/askThreadReader';
import { visibleRecords } from './records';
import type { SandboxWorkspace } from './workspace';
import type { SandboxRuntime } from './runtime';

export function threadReaders(ws: SandboxWorkspace, rt: SandboxRuntime, api: PreviewHandlers): PreviewHandlers {
  const row = (id: string) => ws.conversations.find((r) => r.key === ws.recordConversationKeys[id]);
  const held = (id: string) => visibleRecords(ws, rt).some((r) => r.id === id);
  const sameThread = (a: string, b: string) => a === b || (!!row(a) && row(a)?.key === row(b)?.key);
  async function anchor(req: Omit<AskThreadSelection, 'recordId'> & { recordId?: string | undefined }) {
    const chat = await api.getChat!(req.chatId);
    const item = chat?.items.find((i) => i.id === req.itemId);
    if (!chat || chat.chat.headMessageId !== req.headMessageId || !item || item.sourceRemoved || !held(item.contentId))
      return null;
    const selected = req.recordId ?? item.contentId;
    return held(selected) && sameThread(item.contentId, selected) ? selected : null;
  }
  function contactAnchor(id: string, contactId: string) {
    if (!held(id)) return false;
    const move = rt.read<Record<string, string>>('contact-record-moves', {})[id];
    const aliases = rt.read<Record<string, string>>('contact-aliases', {});
    return move ? move === contactId : ws.recordContacts[id]?.some((c) => (aliases[c] ?? c) === contactId) === true;
  }
  return {
    readAskThreadChatHistory: async (req) => {
      const id = await anchor(req);
      if (!id) throw Error('Citation unavailable');
      return api.inboxChatHistory!({ ...req, recordId: id, scope: {} });
    },
    readAskThreadEmailHistory: async (req) => {
      const id = await anchor(req);
      if (!id) throw Error('Citation unavailable');
      return api.inboxEmailHistory!({ ...req, recordId: id, scope: {} });
    },
    inspectAskThreadContent: async (req) => {
      const id = await anchor(req);
      return id ? api.inspectContent!(id) : null;
    },
    contactEmailThread: (req) => {
      if (!contactAnchor(req.recordId, req.contactId)) return null;
      const r = row(req.recordId);
      if (!r) return null;
      const ids = (ws.conversationMessages[r.key] ?? []).filter(held);
      const pos = ids.indexOf(req.recordId);
      return {
        recordId: req.recordId,
        conversation: r.conversation,
        key: r.key,
        previousId: ids[pos - 1] ?? null,
        nextId: ids[pos + 1] ?? null,
        latestId: ids.at(-1) ?? req.recordId,
        messageCount: ids.length,
        accountLabel: ws.accounts.find((a) => a.id === r.conversation.accountId)?.label ?? '',
        generation: 1,
      };
    },
    readContactEmailHistory: (req) => {
      if (!contactAnchor(req.recordId, req.contactId)) throw Error('Contact evidence unavailable');
      return api.inboxEmailHistory!({ ...req, scope: {} });
    },
    inspectContactEmail: (req) =>
      contactAnchor(req.recordId, req.contactId) && sameThread(req.recordId, req.messageId) && held(req.messageId)
        ? api.inspectContent!(req.messageId)
        : null,
    readContactSlackThread: async (req) => {
      if (!contactAnchor(req.recordId, req.contactId)) return null;
      const r = row(req.recordId);
      if (!r || r.conversation.source !== 'slack') return null;
      const { history } = await api.inboxChatHistory!({ ...req, scope: {}, conversation: r.conversation });
      const original = history.messages[0] ?? null;
      return {
        discussion: { ...history.conversation, parentId: original?.id ?? req.recordId },
        generation: 1,
        history,
        original,
        focusedRecordId: req.recordId,
      };
    },
    knowledgeChatHistory: (k, selection, req) => {
      if (!held(k.recordId) || !sameThread(k.recordId, selection.recordId)) throw Error('Attachment unavailable');
      return api.inboxChatHistory!({ ...req, ...selection, scope: {} });
    },
  };
}
