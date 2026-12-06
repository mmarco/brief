import { createContext, useMemo, useRef, type MutableRefObject } from 'react';
import type { WhatsappQuoteRef } from '../../../../shared/web/whatsappSend';
import type { AnswerKind } from '../../lib/composeSessions';

/**
 * The reply box of the shared live reader (Inbox and Ask's live reader), as message actions inside that reader see it
 * (improve-inbox-reply-composers D4). Absent (null) elsewhere: the Chat page, standalone details and Contact history
 * keep their own Reply behaviour.
 */
export interface ReaderReply {
  /**
   * Slack: `parentId` is the canonical parent of the thread to reply in, or null for the conversation. WhatsApp:
   * `parentId` is null and `quote` is the exact message to quote. The box keeps any saved text.
   */
  setChatTarget(t: { recordId?: string; parentId: string | null; quote?: WhatsappQuoteRef | null }): void;
  /** Email: the message the box answers and the choice (Reply, Reply all, Forward); the box keeps any draft. */
  setMailTarget(recordId: string, kind: AnswerKind): void;
  /** Moves keyboard focus to the box's message field. */
  focus(): void;
  /**
   * The reader's side only: false while no box is shown (the conversation is unavailable), so an action keeps its
   * own behaviour. Absent means a box is there.
   */
  available?(): boolean;
}

export const ReaderReplyContext = createContext<ReaderReply | null>(null);

/**
 * The reader's side of the context: a stable value that forwards to whatever box is mounted in `handleRef`. The value
 * never changes identity, so message rows do not re-render when the box mounts, changes target or unmounts.
 */
export function useReaderReplyHost(): { reply: ReaderReply; handleRef: MutableRefObject<ReaderReply | null> } {
  const handleRef = useRef<ReaderReply | null>(null);
  const reply = useMemo<ReaderReply>(
    () => ({
      setChatTarget: (t) => handleRef.current?.setChatTarget(t),
      setMailTarget: (recordId, kind) => handleRef.current?.setMailTarget(recordId, kind),
      focus: () => handleRef.current?.focus(),
      available: () => handleRef.current !== null,
    }),
    [],
  );
  return { reply, handleRef };
}
