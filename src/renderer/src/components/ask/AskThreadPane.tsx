import { TeamsCitedThread } from './TeamsCitedThread';
import { Button } from '../ui/button';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DrilldownLink as Link } from '../NavigationLink';
import { useOptionalNavigationHistory } from '../../lib/navigationHistoryContext';
import type { AskThreadSelection, HeldThreadTarget, AskContentTarget } from '../../../../shared/web/askThreadReader';
import type { InspectionItem } from '../../../../shared/web/sourceInspection';
import { askThreadBridge } from '../../lib/askThreadBridge';
import { useSourceDataChanged } from '../../lib/useSourceDataChanged';
import { useReadState, useToggleReadKey } from '../../lib/useReadState';
import { ConversationReaderFrame } from '../inbox/ConversationReaderFrame';
import { SourceReader } from '../inbox/SourceReader';
import type { ConversationReaderPort } from '../inbox/conversationReaderPort';
import { purgeReaches, useSourceEvidencePurged } from '../../lib/sourceEvidencePurge';
import { SOURCE_STATUS_LABELS, SourceStatusNote } from '../SourceStatus';

interface AskThreadPaneProps {
  selection: AskThreadSelection;
  /** The displayed ChatView still contains this exact evidence on its confirmed head. */
  sourceOnBranch?: boolean;
  onSelect(recordId: string): void;
  onClose(): void;
}

export function AskThreadPane(props: AskThreadPaneProps): JSX.Element {
  const { selection } = props;
  // Read choices and their retries belong to one selected message. A streaming
  // head update retains that choice; navigating to another message retires it.
  return (
    <AskThreadPaneSelection key={JSON.stringify([selection.chatId, selection.itemId, selection.recordId])} {...props} />
  );
}

function AskThreadPaneSelection({ selection, onClose, sourceOnBranch = false }: AskThreadPaneProps): JSX.Element {
  const authority = JSON.stringify(selection),
    key = JSON.stringify([
      selection.chatId,
      selection.itemId,
      selection.recordId,
      sourceOnBranch ? null : selection.headMessageId,
    ]),
    current = useRef(authority),
    epoch = useRef(0),
    sequence = useRef(0),
    heading = useRef<HTMLHeadingElement>(null);
  current.current = authority;
  const [state, setState] = useState<{
    key: string;
    teams?: import('../../../../shared/web/askThreadReader').TeamsCitationTarget | null;
    target: HeldThreadTarget | null;
    content: AskContentTarget | null;
    loading: boolean;
    error: string;
    reason: string;
  }>({ key: '', target: null, content: null, loading: true, error: '', reason: '' });
  const [readerTitle, setReaderTitle] = useState<import('../inbox/conversationReaderPort').ReaderHeading | null>(null);
  const [row, setRow] = useState<InspectionItem | null>(null);
  const [displayed, setDisplayed] = useState<{ key: string; id: string } | null>(null);
  const read = useCallback(
    async (lane: 'foreground' | 'background' = 'foreground') => {
      const ticket = ++sequence.current,
        e = epoch.current;
      try {
        const result = await askThreadBridge.resolve(selection, lane);
        if (current.current !== authority || epoch.current !== e || sequence.current !== ticket) return;
        setState({
          key,
          teams: result.kind === 'teams' ? result.target : null,
          target: result.kind === 'thread' ? result.target : null,
          content: result.kind === 'content' ? result.target : null,
          loading: false,
          error: '',
          reason: result.kind === 'unavailable' ? result.reason : '',
        });
      } catch {
        if (current.current !== authority || epoch.current !== e || sequence.current !== ticket) return;
        setState((old) => ({
          key,
          target: old.key === key ? old.target : null,
          content: old.key === key ? old.content : null,
          loading: false,
          error: 'Could not verify this thread. Retry.',
          reason: '',
        }));
      }
    },
    [authority, sourceOnBranch],
  );
  useEffect(() => {
    ++epoch.current;
    void read();
    heading.current?.focus({ preventScroll: true });
    return () => {
      ++epoch.current;
      ++sequence.current;
    };
  }, [read]);
  useSourceDataChanged(
    useCallback(() => {
      void read(state.key === key && (state.target || state.content) ? 'background' : 'foreground');
    }, [read, state.key, state.target, state.content, key]),
  );
  // Delete from Brief (or an account Delete) accepted in any window: a shown thread that holds the record leaves at
  // once, any resolve on its way is discarded, and the pane resolves again (a purged citation offers no fallback).
  useSourceEvidencePurged((change) => {
    const shown = state.key === key ? (state.target ?? state.content) : null;
    const reaches =
      purgeReaches(change, selection.recordId ?? null) ||
      (shown !== null &&
        purgeReaches(change, shown.recordId, 'conversation' in shown ? shown.conversation.accountId : shown.accountId));
    if (reaches) {
      ++sequence.current;
      setState({ key, target: null, content: null, loading: true, error: '', reason: '' });
    }
    // The cited record may be one the pane could not show, so any purge asks again (a cheap, local resolve).
    void read(reaches ? 'foreground' : 'background');
  });
  const target = state.key === key ? state.target : null;
  const content = state.key === key ? state.content : null;
  const teams = state.key === key ? state.teams : null;
  const purged = state.key === key && state.reason === 'record-purged';
  const port = useMemo<ConversationReaderPort>(
    () => ({
      readChat: (window, lane) => askThreadBridge.chat({ ...selection, ...window }, lane),
      readEmail: (window, lane) => askThreadBridge.email({ ...selection, ...window }, lane),
      inspect: (recordId, lane) => askThreadBridge.inspect({ ...selection, recordId }, lane),
    }),
    [authority],
  );
  const selectedRow = row?.id === target?.recordId ? row : null;
  const navigation = useOptionalNavigationHistory();
  useEffect(() => {
    if (selectedRow) navigation?.setLabel(selectedRow.title?.trim() || selectedRow.preview?.trim() || 'Message');
    else if (content && readerTitle?.recordId === content.recordId) navigation?.setLabel(readerTitle.title);
    else if (content?.card) navigation?.setLabel(content.card.detail.displayName);
  }, [navigation?.setLabel, selectedRow?.id, selectedRow?.title, selectedRow?.preview, readerTitle, content]);
  const reads = useReadState(
    selectedRow ? [selectedRow] : [],
    displayed?.key === key && displayed.id === selectedRow?.id ? displayed.id : null,
    `${selection.chatId}:${selection.itemId}:${selection.recordId ?? 'cited'}`,
    // A held message may be outside Inbox, so Ask moves no Inbox count at once; a save asks the counts to re-read.
    { pendCounts: false },
  );
  const unread = selectedRow ? reads.unreadOf(selectedRow) : undefined;
  const toggleRead = selectedRow && unread !== undefined ? () => reads.mark(selectedRow.id, unread) : null;
  useToggleReadKey(toggleRead);
  const onDisplayed = (id: string): void => {
    if (current.current === authority && id === target?.recordId) setDisplayed({ key, id });
  };
  return (
    <ConversationReaderFrame
      title={teams?.name}
      heading={
        content?.card
          ? {
              recordId: content.recordId,
              title: content.card.detail.displayName || 'Unnamed card',
              source: content.source,
              accountLabel: content.accountLabel,
              timestamp: null,
            }
          : readerTitle?.recordId === (target?.recordId ?? content?.recordId)
            ? (readerTitle ?? undefined)
            : undefined
      }
      source={target?.conversation.source ?? content?.source}
      accountLabel={target?.accountLabel ?? content?.accountLabel}
      timestamp={selectedRow?.timestamp}
      unread={unread}
      onToggleRead={toggleRead ?? undefined}
      onClose={onClose}
      headingRef={heading}
    >
      {reads.error && (
        <p role="alert">
          {reads.error} <Button onClick={reads.retry}>Retry read choice</Button>
        </p>
      )}
      {state.key !== key || state.loading ? <p role="status">Loading held thread…</p> : null}
      {state.error && (
        <p role="alert">
          {state.error} <Button onClick={() => void read()}>Retry</Button>
        </p>
      )}
      {purged ? (
        <p role="status" data-testid="ask-thread-purged">
          <strong>{SOURCE_STATUS_LABELS['deleted-from-brief']}</strong>. The source content of this citation is no
          longer in Brief. The answer’s own words are unchanged.
        </p>
      ) : null}
      {state.key === key && !state.loading && !state.error && !target && !content && !teams && !purged && (
        <p role="status">
          This thread is no longer available on this branch or device.{' '}
          {state.reason === 'selection-unavailable'
            ? 'The cited source is not on this Ask branch. '
            : state.reason === 'source-unavailable'
              ? 'The source account is unavailable. '
              : state.reason === 'record-unavailable'
                ? 'The live message is unavailable. '
                : ''}
          <Button onClick={() => void read()}>Retry</Button>
        </p>
      )}
      {teams && <TeamsCitedThread target={teams} />}
      {content?.card && content.sourceStatus ? <SourceStatusNote status={content.sourceStatus} /> : null}
      {content && <SourceReader target={content} inspect={port.inspect} onHeading={setReaderTitle} />}
      {target && (
        <div className="inbox-conversation-reader" data-testid="ask-thread-pane">
          <SourceReader
            selection={{ recordId: target.recordId, conversation: target.conversation }}
            port={port}
            sessionKey={`ask:${selection.chatId}:${selection.itemId}`}
            onHeading={(value) => {
              if (current.current === authority) setReaderTitle(value);
            }}
            onRecord={setRow}
            onDisplayed={onDisplayed}
            onReadChoice={reads.chooseUnread}
          />
        </div>
      )}
      {purged ? null : (
        <p>
          <Link to={`/ask/${encodeURIComponent(selection.chatId)}/sources/${encodeURIComponent(selection.itemId)}`}>
            View saved copy
          </Link>
        </p>
      )}
    </ConversationReaderFrame>
  );
}
