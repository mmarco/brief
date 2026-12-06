/**
 * Writes and media the preview's screens make on their own (marking a displayed message or displayed chat messages
 * read, asking for its media). They succeed and change nothing: the preview never changes state, and its records
 * carry no media.
 */
import type { PreviewHandlers } from '../bridge.js';

export const effectHandlers: PreviewHandlers = {
  setRecordRead: () => undefined,
  markChatRecords: () => undefined,
  contentMedia: () => null,
  releaseContentMedia: () => undefined,
};
