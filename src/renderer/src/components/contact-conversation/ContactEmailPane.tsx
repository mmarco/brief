/**
 * The Contact page's email pane (native-email-rendering D11): "Show email" on an email in the Contact's conversation
 * opens it here, in the same reader as Inbox's reading pane: the conversation frame and header, the email in its
 * original view, its per-message actions, Open in source and the reader's reply box, with that email selected and its
 * context emails collapsed. It reads the email's held thread under the Contact's history (contactEmailThread), so an
 * archived email opens too. Opening marks the email read, as the Inbox pane does.
 *
 * Close returns the rail to the pane it showed before. A Delete from Brief or an account Delete that reaches the email
 * closes the pane.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { brief } from '../../lib/brief.js';
import type { ContactEmailThreadTarget } from '../../../../shared/web/askThreadReader';
import type { InspectionItem } from '../../../../shared/web/sourceInspection';
import { useSourceDataChanged } from '../../lib/useSourceDataChanged';
import { useReadState, useToggleReadKey } from '../../lib/useReadState';
import { ConversationReaderFrame } from '../inbox/ConversationReaderFrame';
import { SourceReader } from '../inbox/SourceReader';
import type { ConversationReaderPort, ReaderHeading } from '../inbox/conversationReaderPort';
import { purgeReaches, useSourceEvidencePurged } from '../../lib/sourceEvidencePurge';
import { Button } from '../ui/button';

export function ContactEmailPane({
  contactId,
  recordId,
  expectedGeneration,
  onClose,
  onGeneration,
}: {
  contactId: string;
  recordId: string;
  expectedGeneration?: number | undefined;
  onClose(): void;
  onGeneration?: ((generation: number) => void) | undefined;
}): JSX.Element {
  const key = `${contactId}\0${recordId}`;
  const current = useRef(key);
  current.current = key;
  const heading = useRef<HTMLHeadingElement>(null);
  const [state, setState] = useState<{
    key: string;
    target: ContactEmailThreadTarget | null;
    loading: boolean;
    error: string;
  }>({ key: '', target: null, loading: true, error: '' });
  const [readerTitle, setReaderTitle] = useState<ReaderHeading | null>(null);
  const [row, setRow] = useState<InspectionItem | null>(null);
  const [displayed, setDisplayed] = useState<{ key: string; id: string } | null>(null);
  const closeRef = useRef(onClose);
  // The key whose thread this pane has shown, so a later null read closes it instead of saying unavailable.
  const shown = useRef<string | null>(null);
  const shownGeneration = useRef<number | undefined>();
  const generationFence = useRef(expectedGeneration);
  generationFence.current = expectedGeneration;
  const reportGeneration = useRef(onGeneration);
  reportGeneration.current = onGeneration;
  const sequence = useRef(0);
  closeRef.current = onClose;

  const read = useCallback(
    async (lane: 'foreground' | 'background' = 'foreground') => {
      const asked = key;
      const ticket = ++sequence.current;
      const generation = shown.current === asked ? shownGeneration.current : generationFence.current;
      try {
        const target = await (lane === 'background' ? brief('background') : brief()).contactEmailThread({
          contactId,
          recordId,
          scope: 'exchanges',
          ...(generation !== undefined ? { generation } : {}),
        });
        if (current.current !== asked || sequence.current !== ticket) return;
        // A thread shown before and now gone was deleted or left the Contact: the pane closes.
        if (!target && (shown.current === asked || generation !== undefined)) {
          closeRef.current();
          return;
        }
        if (target) {
          shown.current = asked;
          shownGeneration.current = target.generation;
          if (target.generation !== undefined) reportGeneration.current?.(target.generation);
        }
        setState({ key: asked, target, loading: false, error: '' });
      } catch {
        if (current.current !== asked || sequence.current !== ticket) return;
        setState((old) => ({
          key: asked,
          target: old.key === asked ? old.target : null,
          loading: false,
          error: 'Could not open this email. Retry.',
        }));
      }
    },
    [contactId, recordId, key],
  );
  useEffect(() => {
    void read();
    heading.current?.focus({ preventScroll: true });
    return () => {
      sequence.current++;
    };
  }, [read]);
  useSourceDataChanged(
    useCallback(() => {
      void read(state.key === key && state.target ? 'background' : 'foreground');
    }, [read, state.key, state.target, key]),
  );
  useSourceEvidencePurged((change) => {
    const shown = state.key === key ? state.target : null;
    if (purgeReaches(change, recordId) || (shown && purgeReaches(change, shown.recordId, shown.conversation.accountId)))
      closeRef.current();
  });

  const target = state.key === key ? state.target : null;
  const generation = target?.generation;
  const port = useMemo<ConversationReaderPort>(
    () => ({
      readChat: () => Promise.reject(new Error('contact-email-pane-mail-only')),
      readEmail: (window, lane) =>
        (lane === 'background' ? brief('background') : brief()).readContactEmailHistory({
          contactId,
          recordId,
          scope: 'exchanges',
          ...(generation !== undefined ? { generation } : {}),
          ...window,
        }),
      inspect: (messageId, lane) =>
        (lane === 'background' ? brief('background') : brief()).inspectContactEmail({
          contactId,
          recordId,
          scope: 'exchanges',
          ...(generation !== undefined ? { generation } : {}),
          messageId,
        }),
    }),
    [contactId, recordId, generation],
  );
  const selectedRow = row?.id === target?.recordId ? row : null;
  const reads = useReadState(
    selectedRow ? [selectedRow] : [],
    displayed?.key === key && displayed.id === selectedRow?.id ? displayed.id : null,
    `contact-email:${key}`,
    // A held email may be outside Inbox, so no Inbox count moves at once; a save asks the counts to re-read.
    { pendCounts: false },
  );
  const unread = selectedRow ? reads.unreadOf(selectedRow) : undefined;
  const toggleRead = selectedRow && unread !== undefined ? () => reads.mark(selectedRow.id, unread) : null;
  useToggleReadKey(toggleRead);
  const onDisplayed = (id: string): void => {
    if (current.current === key && id === target?.recordId) setDisplayed({ key, id });
  };

  return (
    <ConversationReaderFrame
      heading={readerTitle?.recordId === target?.recordId ? (readerTitle ?? undefined) : undefined}
      source={target?.conversation.source}
      accountLabel={target?.accountLabel}
      timestamp={selectedRow?.timestamp}
      unread={unread}
      onToggleRead={toggleRead ?? undefined}
      onClose={onClose}
      headingRef={heading}
    >
      {reads.error && (
        <p role="alert">
          {reads.error}{' '}
          <Button variant="ghost" size="compact" onClick={reads.retry}>
            Retry read choice
          </Button>
        </p>
      )}
      {state.key !== key || state.loading ? <p role="status">Loading email…</p> : null}
      {state.error && (
        <p role="alert">
          {state.error}{' '}
          <Button variant="ghost" size="compact" onClick={() => void read()}>
            Retry
          </Button>
        </p>
      )}
      {state.key === key && !state.loading && !state.error && !target ? (
        <p role="status">This email is no longer available.</p>
      ) : null}
      {target && (
        <div className="inbox-conversation-reader" data-testid="contact-email-pane">
          <SourceReader
            selection={{ recordId: target.recordId, conversation: target.conversation }}
            port={port}
            sessionKey={`contact-email:${key}`}
            onHeading={(value) => {
              if (current.current === key) setReaderTitle(value);
            }}
            onRecord={setRow}
            onDisplayed={onDisplayed}
            onReadChoice={reads.chooseUnread}
          />
        </div>
      )}
    </ConversationReaderFrame>
  );
}
