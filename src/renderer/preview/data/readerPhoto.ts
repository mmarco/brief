import type { PreviewHandlers } from '../bridge';
import type { ChatMessage } from '../../../shared/web/chat';
import { screenHandlers } from './screenExamples';
import { threadHandlers, findMessage } from './threads';
import { detailOf } from './details';
import { mediaExample } from './mediaExample';

const id = 'preview-imessage-sam';
const file = mediaExample.attachments[0]!;
const photo = { ...mediaExample, accountId: 'preview-imessage', recordId: id, source: 'imessage' as const };
function withPhoto(messages: ChatMessage[]) {
  const item = findMessage(id);
  const detail = item && detailOf(item);
  const target = messages.find((m) => m.id === id);
  if (target && detail?.source === 'imessage')
    target.detail = {
      ...detail,
      attachments: [
        {
          id: file.id,
          filename: file.filename,
          mimeType: 'image/svg+xml',
          state: 'copied',
          size: 800,
          bytes: 800,
          error: null,
        },
      ],
    };
}
export const photoHandlers: PreviewHandlers = {
  chatHistory: async (request) => {
    const result = await screenHandlers.chatHistory!(request);
    withPhoto(result.messages);
    return result;
  },
  inboxChatHistory: async (request) => {
    const result = await threadHandlers.inboxChatHistory!(request);
    withPhoto(result.history.messages);
    return result;
  },
  contentMedia: (record) => (record === id ? photo : null),
  contactMediaPreviews: (ids) => (ids.includes(id) ? [photo] : []),
  releaseContentMedia: () => undefined,
  prepareContentMedia: () => file,
};
