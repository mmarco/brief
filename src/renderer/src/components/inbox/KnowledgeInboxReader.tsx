import { conversationHref, isChatSource } from '../../../../shared/web/chat';
import { RootLink } from '../NavigationLink';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { HeldThreadSelection } from '../../../../shared/web/askThreadReader';
import type { KnowledgeAttachmentKey } from '../../../../shared/web/knowledge';
import type { KnowledgeRow } from '../../../../shared/web/knowledge';
import { brief } from '../../lib/brief';
import { useInspectedContent } from '../../lib/useInspectedContent';
import { AttachmentAutoFetchContext } from '../content-detail/attachmentAutoFetch';
import { InspectedContentReader } from '../content-detail/InspectedContentReader';
import { ConversationReaderFrame } from './ConversationReaderFrame';
import type { ConversationReaderPort, ReaderHeading } from './conversationReaderPort';
import { SourceReader } from './SourceReader';
import { useKnowledgeAttachmentFocus } from './useKnowledgeAttachmentFocus';
import { Button } from '../ui/button';

/** A held attachment enters the same source reader as Inbox, with a Knowledge-scoped read port. */
export function KnowledgeInboxReader({
  row,
  onClose,
  backToFile = false,
  contextPane = false,
}: {
  row: KnowledgeRow & { key: KnowledgeAttachmentKey };
  onClose(): void;
  backToFile?: boolean;
  contextPane?: boolean;
}): JSX.Element {
  const key = row.key;
  const identity = JSON.stringify(key);
  const [result, setResult] = useState<{
    identity: string;
    selection: HeldThreadSelection | null;
    error: boolean;
  } | null>(null);
  const [heading, setHeading] = useState<ReaderHeading | null>(null);
  const readerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let current = true;
    setResult(null);
    setHeading(null);
    void brief()
      .resolveKnowledgeAttachment(key)
      .then(
        (selection) => {
          if (current) setResult({ identity, selection, error: false });
        },
        () => {
          if (current) setResult({ identity, selection: null, error: true });
        },
      );
    return () => {
      current = false;
    };
  }, [identity]);
  const selection = result?.identity === identity ? result.selection : null;
  useKnowledgeAttachmentFocus(readerRef, selection ? key.attachmentId : null, contextPane);
  const conversation = selection?.conversation;
  const chat =
    conversation && isChatSource(conversation.source) && conversation.identity.kind === 'native'
      ? conversationHref(
          {
            source: conversation.source,
            accountId: conversation.accountId,
            nativeConversationId: conversation.identity.id,
          },
          key.recordId,
        )
      : null;
  const port = useMemo<ConversationReaderPort>(
    () => ({
      readChat: (window, lane = 'foreground') =>
        (lane === 'background' ? brief('background') : brief()).knowledgeChatHistory(key, selection!, window),
      readEmail: (window, lane = 'foreground') =>
        (lane === 'background' ? brief('background') : brief()).knowledgeEmailHistory(key, selection!, window),
      inspect: (recordId, lane = 'foreground') =>
        (lane === 'background' ? brief('background') : brief()).knowledgeAttachmentDetail(key, recordId),
    }),
    [identity, selection],
  );
  return (
    <ConversationReaderFrame
      closeLabel={contextPane ? 'Close message pane' : 'Close reader'}
      attachmentSource
      heading={
        heading ?? {
          recordId: key.recordId,
          title: row.title,
          source: row.source as ReaderHeading['source'],
          accountLabel: row.accountLabel,
          timestamp: row.timestamp,
        }
      }
      source={heading?.source ?? (row.source as ReaderHeading['source'])}
      accountLabel={heading?.accountLabel ?? row.accountLabel ?? undefined}
      timestamp={heading?.timestamp ?? row.timestamp}
      onClose={onClose}
    >
      {contextPane && selection ? (
        <div className="knowledge-source-return">
          <RootLink to={chat ?? '/inbox?record=' + encodeURIComponent(key.recordId)}>
            {chat ? 'Open in Chat' : 'Open in Inbox'}
          </RootLink>
        </div>
      ) : null}
      {backToFile ? (
        <div className="knowledge-source-return">
          <Button size="compact" variant="ghost" aria-label="Back to file" onClick={onClose}>
            Back to file
          </Button>
        </div>
      ) : null}
      <AttachmentAutoFetchContext.Provider value={false}>
        {!result || result.identity !== identity ? <p role="status">Opening message…</p> : null}
        {result?.identity === identity && result.error ? <p role="alert">Could not verify this attachment.</p> : null}
        {result?.identity === identity && !result.error && selection ? (
          <div ref={readerRef} className="inbox-conversation-reader" data-testid="inbox-conversation-reader">
            <SourceReader
              selection={selection}
              sessionKey={`knowledge:${identity}`}
              port={port}
              contextLabel="Knowledge"
              onRecord={() => undefined}
              onDisplayed={() => undefined}
              onReadChoice={() => undefined}
              onHeading={setHeading}
            />
          </div>
        ) : null}
        {result?.identity === identity && !result.error && !selection ? (
          <RetainedAttachment key={identity} item={key} />
        ) : null}
      </AttachmentAutoFetchContext.Provider>
    </ConversationReaderFrame>
  );
}

function RetainedAttachment({ item }: { item: KnowledgeAttachmentKey }): JSX.Element {
  const loader = useMemo(
    () =>
      (recordId: string, lane: 'foreground' | 'background' = 'foreground') =>
        (lane === 'background' ? brief('background') : brief()).knowledgeAttachmentDetail(item, recordId),
    [JSON.stringify(item)],
  );
  const inspection = useInspectedContent(item.recordId, 'content', undefined, loader);
  return (
    <div className="content-inspector">
      <InspectedContentReader embedded inspection={inspection} recordId={item.recordId} />
    </div>
  );
}
