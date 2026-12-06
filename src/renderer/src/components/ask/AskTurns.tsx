/**
 * The turns of the displayed branch, shared by Ask's page and the Contact pane (D145): each question, and each answer
 * with its tool activity, the per-source read line and its saved copies. Sending, streaming and branch actions stay with
 * the session controller (`useAskSession`).
 */

import type { ChatMessage, ChatToolCall } from '../../../../shared/web/types.js';
import type { useAskSession } from '../../lib/useAskSession.js';
import { formatListDate } from '../../lib/listDate.js';
import { savedCopyHref } from '../../lib/askCitationInbox.js';
import { ContactMentionChip } from '../ContactMentionPicker.js';
import { AnswerMessage } from './AnswerMessage.js';
import { ChatTurn } from './AnswerPresentation.js';
import type { CitationMap } from './citationMaps.js';

/** Copy an answer with its citations rendered as source titles, not raw ids. */
export function copyText(message: ChatMessage, titleById: ReadonlyMap<string, string>): string {
  return message.content.replace(/\{\{cite:([^}]+)\}\}/g, (whole, id: string) => titleById.get(id) ?? whole);
}

export function AskQuestionText({ message }: { message: ChatMessage }): JSX.Element {
  const mention = message.contactMention;
  if (!mention) return <>{message.content}</>;
  return (
    <>
      {message.content.slice(0, mention.start)}
      <ContactMentionChip label={message.content.slice(mention.start, mention.end)} />
      {message.content.slice(mention.end)}
    </>
  );
}

export interface AskTurnsProps {
  session: ReturnType<typeof useAskSession>;
  citationMaps: ReadonlyMap<string, CitationMap>;
  /** Ask's page shows the first question as its title, so its turns start after it. */
  skipFirstQuestion?: boolean | undefined;
  /** Runs before a branch switch (Ask's page closes its thread reader). */
  onBranch?: (() => void) | undefined;
  /** AnswerMessage's variant: `pane` in a Contact's Ask pane (align-contact-page-with-mocks D7). */
  variant?: 'page' | 'pane' | 'dock' | undefined;
}

export function AskTurns({ session, citationMaps, skipFirstQuestion, onBranch, variant }: AskTurnsProps): JSX.Element {
  const { chat, regenerating } = session;
  const messages: ChatMessage[] = chat?.messages ?? [];
  const items = chat?.items ?? [];
  const firstQuestion = skipFirstQuestion ? messages.find((message) => message.role === 'user') : undefined;
  const turns = firstQuestion === undefined ? messages : messages.filter((message) => message.id !== firstQuestion.id);
  const callsByMessage = new Map<string, ChatToolCall[]>();
  for (const call of chat?.toolCalls ?? [])
    callsByMessage.set(call.messageId, [...(callsByMessage.get(call.messageId) ?? []), call]);

  return (
    <ol className="ask-thread">
      {turns.map((message) => {
        if (message.role === 'user') {
          return (
            <ChatTurn key={message.id} role="user" messageId={message.id}>
              <p className="ask-turn__meta">You · {formatListDate(message.createdAt, false, Date.now())}</p>
              <p className="ask-question">
                <AskQuestionText message={message} />
              </p>
            </ChatTurn>
          );
        }
        const own = items.filter((i) => i.messageId === message.id);
        const legacy = items.filter((i) => i.messageId === message.parentId);
        const calls = callsByMessage.get(message.id) ?? [];
        const map = citationMaps.get(message.id);
        return (
          <ChatTurn key={message.id} role="answer" messageId={message.id}>
            <AnswerMessage
              variant={variant}
              message={message}
              toolCalls={calls}
              readItems={own}
              recordTitle={(id) => own.find((i) => i.contentId === id)?.entry.title ?? undefined}
              recordHref={(id) => {
                const item = own.find((i) => i.contentId === id);
                return item ? savedCopyHref(item) : undefined;
              }}
              onBranch={(delta) => {
                onBranch?.();
                session.switchBranch(message.id, delta);
              }}
              titleById={map?.titles ?? new Map()}
              copiesById={map?.copies}
              {...(map?.hrefs ? { hrefById: map.hrefs } : {})}
              noSources={
                message.status !== 'streaming' && own.length === 0 && legacy.length === 0 && calls.length === 0
              }
              onStop={() => session.stop(message.id)}
              regenerating={regenerating}
              onRegenerate={() => session.regenerate(message.parentId)}
              onCopy={() => void navigator.clipboard.writeText(copyText(message, map?.titles ?? new Map()))}
            />
          </ChatTurn>
        );
      })}
    </ol>
  );
}
