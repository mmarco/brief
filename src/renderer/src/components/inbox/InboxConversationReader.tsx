import { Button } from '../ui/button';
import { brief } from '../../lib/brief.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { DrilldownLink as Link } from '../NavigationLink.js';
import {
  type InboxConversationScope,
  type InboxConversationTarget,
  type InboxTargetRequest,
} from '../../../../shared/web/inboxConversations';
import type { InboxReaderProps } from './conversationReaderPort';
import { SourceReader } from './SourceReader';
import { freshInboxRead } from '../../hooks/useInboxConversationPages';
import { useSourceDataChanged } from '../../lib/useSourceDataChanged';
import { contentHref } from '../../lib/openContent';
export function InboxConversationReader({
  request,
  fallbackScope,
  onTarget,
  ...callbacks
}: {
  request: InboxTargetRequest;
  /**
   * Where the record also resolves when `request.scope` does not hold it: the other list of All's Unread and Starred
   * filters (move-unread-starred-to-filters), so a conversation opened before a toggle stays open in the reader.
   */
  fallbackScope?: InboxConversationScope | undefined;
  onSelect(id: string, context: boolean): void;
  onTarget(target: InboxConversationTarget | null): void;
} & Omit<InboxReaderProps, 'request'>): JSX.Element {
  const key = JSON.stringify([request, fallbackScope ?? null]),
    current = useRef(key),
    epoch = useRef(0),
    sequence = useRef(0),
    [state, setState] = useState<{
      key: string;
      target: InboxConversationTarget | null;
      loading: boolean;
      error: string;
    }>({ key: '', target: null, loading: true, error: '' }),
    callback = useRef(onTarget);
  callback.current = onTarget;
  current.current = key;
  const read = useCallback(
    async (lane: 'foreground' | 'background' = 'foreground') => {
      const ticket = ++sequence.current,
        e = epoch.current;
      try {
        const reader = lane === 'background' ? brief('background') : brief();
        const target = await freshInboxRead(async () => {
          const own = await reader.resolveInboxConversationTarget(request);
          return own || !fallbackScope
            ? own
            : await reader.resolveInboxConversationTarget({ ...request, scope: fallbackScope });
        });
        if (current.current === key && epoch.current === e && sequence.current === ticket) {
          setState({ key, target, loading: false, error: '' });
          callback.current(target);
        }
      } catch {
        if (current.current === key && epoch.current === e && sequence.current === ticket)
          setState({ key, target: null, loading: false, error: 'Cannot verify this Inbox selection. Retry.' });
      }
    },
    [key],
  );
  useEffect(() => {
    ++epoch.current;
    setState({ key, target: null, loading: true, error: '' });
    callback.current(null);
    void read();
    return () => {
      ++epoch.current;
      ++sequence.current;
    };
  }, [key, read]);
  useSourceDataChanged(
    useCallback(() => {
      void read(state.key === key && state.target ? 'background' : 'foreground');
    }, [read, state.key, state.target, key]),
  );
  const target = state.key === key ? state.target : null;
  if (state.key !== key || state.loading) return <p role="status">Resolving Inbox conversation…</p>;
  if (state.error)
    return (
      <p role="alert">
        {state.error}{' '}
        <Button variant="secondary" size="compact" onClick={() => void read()}>
          Retry
        </Button>
      </p>
    );
  if (!target)
    return (
      <p role="status">
        This item is outside the selected Inbox view or is no longer available.{' '}
        <Link to={contentHref(request.recordId)}>Open Content</Link>.
      </p>
    );
  const selection = { ...request, scope: target.scope, conversation: target.conversation };
  return (
    <div className="inbox-conversation-reader" data-testid="inbox-conversation-reader">
      {!target.qualifying && (
        <p role="status" className="inbox-context-coverage">
          Context message · {target.messageCount.toLocaleString()} messages qualify in the current Inbox filter.
        </p>
      )}
      <SourceReader request={selection} {...callbacks} />
    </div>
  );
}
