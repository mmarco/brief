import { PaneMediaPreview } from '../content-detail/PaneMediaPreview';
import { useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { ReaderLayoutContext } from '../../lib/inboxReaderAnchor';
import type { SourceKind } from '../../../../shared/web/sourceDescriptors';
import { CONTENT_SOURCE_LABELS } from '../content/sourceLabels';
import { AttachmentSourceIcon } from '../knowledge/AttachmentSourceIcon';
import { SourceLogo } from '../ui/SourceLogo';
import { IconButton } from '../ui/button';
import { Icon } from '../ui/Icon';
import { formatRecordDate } from '../../lib/listDate';

import type { ReaderHeading } from './conversationReaderPort';
import { DmHeading } from '../chat/DmHeading';
import { ReaderMailEnvelope } from './ReaderMailEnvelope';
import {
  ReaderMailActionsContext,
  ReaderMailHistoryContext,
  ReaderSourceLinkContext,
  ReaderStarShortcutContext,
} from './readerMailHeader';
import '../../styles/source-readers.css';

export interface ConversationReaderFrameProps {
  previewKey?: string;
  heading?: ReaderHeading | undefined;
  /** The title of a host with no source record (a file added to Brief); `heading.title` wins. */
  title?: string | undefined;
  source?: SourceKind | undefined;
  attachmentSource?: boolean | undefined;
  accountLabel?: string | undefined;
  conversationKind?: 'direct' | 'group' | 'channel' | 'private' | undefined;
  timestamp?: number | null | undefined;
  unread?: boolean | undefined;
  onToggleRead?: (() => void) | undefined;
  closeLabel?: string;
  onClose(): void;
  children: ReactNode;
  readerOpen?: boolean | undefined;
  /** Escape closes the reader while this holds (default: readerOpen); Inbox's local draft editor has its own head. */
  closeOnEscape?: boolean | undefined;
  /** The host's control on the first line, between the source link and Expand: Inbox's conversation star. */
  actions?: ReactNode | undefined;
  layout?: { expanded: boolean; onToggleExpanded: () => void } | undefined;
  headingRef?: Ref<HTMLHeadingElement> | undefined;
  /** Inbox only: S stars the selected mail message. Other hosts leave the key alone. */
  starShortcut?: boolean | undefined;
}
/**
 * Shared reader chrome; Inbox alone controls optional width changes. Every source has the same two lines
 * (unify-inbox-reader-headers D1, D2; inbox-conversations "The reader header has one layout for every source"): the
 * source and account, then the date, the detail's "Open in …" link, the host's star, Expand and Close; then the title.
 * Mail adds its history slot, a rule and the sender line, which ends with the selected message's actions.
 */
export function ConversationReaderFrame({
  source,
  attachmentSource,
  accountLabel,
  conversationKind,
  timestamp,
  heading,
  title,
  onClose,
  closeLabel = 'Close reader',
  children,
  readerOpen = true,
  previewKey,
  closeOnEscape = readerOpen,
  actions,
  headingRef,
  layout,
  starShortcut = false,
}: ConversationReaderFrameProps): JSX.Element {
  const toggle = useRef<HTMLButtonElement>(null);
  const [mailActionsSlot, setMailActionsSlot] = useState<HTMLDivElement | null>(null);
  const [mailHistorySlot, setMailHistorySlot] = useState<HTMLDivElement | null>(null);
  const isMail = source === 'gmail' || source === 'outlook-mail' || source === 'apple-mail';
  const [sourceLinkSlot, setSourceLinkSlot] = useState<HTMLSpanElement | null>(null);
  // The selected record's date: the heading's once a reader reports it, else the host's row.
  const date = heading?.timestamp ?? timestamp ?? null;
  const anchors = useMemo(() => {
    const adapters = new Set<() => () => void>();
    return {
      adapters,
      dismissReply: null as (() => void) | null,
      preserve(change: () => void) {
        const restores = [...adapters].map((capture) => capture());
        change();
        requestAnimationFrame(() => {
          for (const restore of restores) restore();
        });
      },
    };
  }, []);
  const restoreWidth = () =>
    anchors.preserve(() => {
      layout?.onToggleExpanded();
      toggle.current?.focus({ preventScroll: true });
    });
  return (
    <ReaderLayoutContext.Provider value={anchors}>
      <ReaderMailActionsContext.Provider value={mailActionsSlot}>
        <ReaderSourceLinkContext.Provider value={sourceLinkSlot}>
          <ReaderStarShortcutContext.Provider value={starShortcut && readerOpen}>
            <ReaderMailHistoryContext.Provider value={mailHistorySlot}>
              <section
                className={`brief-inbox__reader-pane${readerOpen ? ' reader-pane--open' : ''}${layout?.expanded ? ' reader-pane--expanded' : ''}${source === 'imessage' ? ' reader-pane--messages' : ''}`}
                aria-label="Content reader"
                data-testid="conversation-reader-frame"
                onKeyDown={(e) => {
                  if (e.key !== 'Escape' || e.defaultPrevented || !closeOnEscape) return;
                  const target = e.target as HTMLElement;
                  if (
                    target.closest(
                      'input, textarea, select, [contenteditable="true"], [role="menu"], [role="dialog"], [role="listbox"]',
                    )
                  )
                    return;
                  if (document.querySelector('[role="menu"], [role="listbox"], [role="dialog"][data-state="open"]'))
                    return;
                  e.preventDefault();
                  if (anchors.dismissReply) {
                    anchors.dismissReply();
                    return;
                  }
                  if (layout?.expanded && window.innerWidth > 900) restoreWidth();
                  else onClose();
                }}
              >
                <PaneMediaPreview readerKey={previewKey}>
                  {readerOpen && (
                    <div
                      className={`brief-inbox__reader-head reader-pane-header${isMail ? ' reader-pane-header--mail' : ''}${source === 'imessage' ? ' reader-pane-header--messages' : ''}`}
                      data-testid="inbox-reader-bar"
                    >
                      {/* Mail order (D9): source line, subject line, history slot, rule, envelope. */}
                      <div className="reader-pane-source-line">
                        <div className="reader-pane-meta">
                          {source && attachmentSource ? (
                            <AttachmentSourceIcon source={source} account={accountLabel} />
                          ) : source ? (
                            <span
                              className="brief-inbox__reader-source"
                              title={source === 'imessage' ? (accountLabel ?? undefined) : undefined}
                            >
                              <SourceLogo source={source} size={16} />
                              <strong>
                                {source === 'apple-contacts'
                                  ? 'Apple Contacts'
                                  : source === 'google-contacts'
                                    ? 'Google Contacts'
                                    : CONTENT_SOURCE_LABELS[source]}
                              </strong>
                              <span
                                className="brief-inbox__reader-account"
                                title={source === 'imessage' ? undefined : (accountLabel ?? undefined)}
                              >
                                {source === 'imessage'
                                  ? ` · iMessage${conversationKind ? ` · ${conversationKind === 'direct' ? 'Direct' : 'Group'} conversation` : ''}`
                                  : accountLabel}
                              </span>
                            </span>
                          ) : (
                            <span />
                          )}
                        </div>
                        <span className="reader-pane-end" data-testid="reader-header-end">
                          {date !== null && Number.isFinite(date) && (
                            <time className="brief-inbox__reader-date" dateTime={new Date(date).toISOString()}>
                              {formatRecordDate(date, false)}
                            </time>
                          )}
                          {/* A detail in this frame draws its "Open in …" link here (OpenInSource). */}
                          <span
                            ref={setSourceLinkSlot}
                            className="reader-source-link-slot"
                            data-testid="reader-source-link"
                          />
                          {actions}
                          <span className="brief-inbox__reader-actions" data-testid="reader-pane-controls">
                            {layout && (
                              <IconButton
                                ref={toggle}
                                variant="ghost"
                                size="compact"
                                className="reader-pane-expand"
                                label={layout.expanded ? 'Restore split view' : 'Expand reader'}
                                title={layout.expanded ? 'Restore split view' : 'Expand reader'}
                                onClick={restoreWidth}
                              >
                                <Icon name={layout.expanded ? 'close_fullscreen' : 'open_in_full'} size={18} />
                              </IconButton>
                            )}
                            <IconButton
                              variant="ghost"
                              size="compact"
                              data-testid="inbox-close-reader"
                              label={closeLabel}
                              aria-keyshortcuts="Escape"
                              title="Close (Esc)"
                              onClick={onClose}
                            >
                              <Icon name="close" size={18} />
                            </IconButton>
                          </span>
                        </span>
                      </div>
                      <div className="reader-pane-title-line">
                        <h2
                          ref={headingRef}
                          tabIndex={-1}
                          className="reader-pane-title"
                          title={heading?.title ?? title}
                        >
                          <DmHeading
                            title={heading?.title ?? title ?? 'Loading conversation…'}
                            participants={heading?.headingParticipants}
                            tail={heading?.headingTail}
                          />
                        </h2>
                      </div>
                      {isMail && (
                        <div
                          ref={setMailHistorySlot}
                          className="reader-pane-history"
                          data-testid="reader-mail-history"
                        />
                      )}
                      {heading?.mail && <div className="reader-pane-rule" aria-hidden="true" />}
                      {isMail && (
                        <div className="reader-pane-envelope-line">
                          {heading?.mail && <ReaderMailEnvelope mail={heading.mail} timestamp={heading.timestamp} />}
                          <div ref={setMailActionsSlot} className="reader-pane-mail-actions" />
                        </div>
                      )}
                    </div>
                  )}
                  {children}
                </PaneMediaPreview>
              </section>
            </ReaderMailHistoryContext.Provider>
          </ReaderStarShortcutContext.Provider>
        </ReaderSourceLinkContext.Provider>
      </ReaderMailActionsContext.Provider>
    </ReaderLayoutContext.Provider>
  );
}
