import type { ChatMessage, ContextItem, SavedFileCitation } from '../../../../shared/web/types.js';
import { fileLink } from '../../../../shared/web/fileIndex.js';
import { copyTitle } from '../../lib/searchRowText.js';
import { SOURCE_STYLES, UNKNOWN_SOURCE_STYLE } from '../contentSourceStyles.js';
import { citationDestinationHref } from '../../lib/askCitationInbox.js';

export type CitationMap = { titles: Map<string, string>; hrefs: Map<string, string>; copies: Map<string, ContextItem> };

/**
 * Each answer's citable records: everything the model had on the branch up to
 * and including that answer — sources attached to earlier questions (the old
 * flow) and copies of what earlier answers' tools returned, plus its own.
 * `hrefFor` is where a citation opens: the Assistant page's reader by default, the cited-record view for the dock.
 */
export function citationMapsByAnswer(
  messages: readonly ChatMessage[],
  items: readonly ContextItem[],
  hrefFor: (item: ContextItem) => string = citationDestinationHref,
  files: readonly SavedFileCitation[] = [],
): Map<string, CitationMap> {
  const byMessage = new Map<string, ContextItem[]>();
  for (const item of items) byMessage.set(item.messageId, [...(byMessage.get(item.messageId) ?? []), item]);
  const filesByMessage = new Map<string, SavedFileCitation[]>();
  for (const file of files) filesByMessage.set(file.messageId, [...(filesByMessage.get(file.messageId) ?? []), file]);
  const titles = new Map<string, string>();
  const hrefs = new Map<string, string>();
  const copies = new Map<string, ContextItem>();
  const add = (message: ChatMessage): void => {
    for (const item of byMessage.get(message.id) ?? []) {
      const key = `content:${item.contentId}`;
      if (titles.has(key)) continue;
      titles.set(
        key,
        copyTitle(
          item.entry,
          (SOURCE_STYLES[item.entry.source as keyof typeof SOURCE_STYLES] ?? UNKNOWN_SOURCE_STYLE).label,
        ),
      );
      hrefs.set(key, hrefFor(item));
      copies.set(key, item);
    }
    for (const file of filesByMessage.get(message.id) ?? []) {
      if (titles.has(file.citationId)) continue;
      titles.set(file.citationId, `${file.title}, page ${file.page}${file.live ? '' : ' (saved excerpt)'}`);
      hrefs.set(
        file.citationId,
        file.live
          ? fileLink({ id: file.fileId, revision: file.revision, page: file.page })
          : `/ask/${encodeURIComponent(file.chatId)}/files/${encodeURIComponent(file.id)}`,
      );
    }
  };
  const byAnswer = new Map<string, CitationMap>();
  for (const message of messages) {
    add(message);
    if (message.role === 'assistant')
      byAnswer.set(message.id, { titles: new Map(titles), hrefs: new Map(hrefs), copies: new Map(copies) });
  }
  return byAnswer;
}
