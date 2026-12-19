import { useReadDay } from '../../lib/useReadDay';
import { hasReadStatus } from '../../../../shared/web/inboxDateRange';
import { useRecordDelete } from '../SourceRecordDelete';
import { IconButton, Button } from '../ui/button';
import { useEffect, useRef, useState } from 'react';
import { brief } from '../../lib/brief';
import { Icon } from '../ui/Icon';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../ui/dropdown-menu';
import { MessageStar } from '../stars/MessageStar';
import { StarSyncGrantDialog } from '../stars/StarSyncGrantDialog';
import '../chat/message-actions.css';

export type ReadChoice = (id: string) => void | ((saved: boolean) => void);
/** The mail sources a message's actions serve. */
export type MailActionSource = 'gmail' | 'apple-mail' | 'outlook-mail';
export const isMailActionSource = (source: string): source is MailActionSource =>
  source === 'gmail' || source === 'apple-mail' || source === 'outlook-mail';
/** Why Apple Mail's Reply, Reply all, Forward and toolbar Reply stay disabled (email-compose). */
export const APPLE_MAIL_COMPOSE_UNAVAILABLE =
  'Apple Mail composition is unavailable until formatting and attachment validation passes.';
interface Props {
  timestamp?: number | null;
  localDelete?: { title?: string | null | undefined } | undefined;
  recordId: string;
  source: MailActionSource;
  unavailable?: boolean | undefined;
  onReadChoice?: ReadChoice | undefined;
  /**
   * The toolbar Reply (email-compose), given the Reply button so the store knows which host chose it. Without it the
   * Reply stays disabled with its reason: Apple Mail's unavailable reason, or that Reply is not offered here.
   */
  onReply?: ((from: HTMLElement) => void) | undefined;
  /** The selected message's actions in the reader header: its star takes the S shortcut (unify-inbox-reader-headers D3). */
  shortcut?: boolean | undefined;
}
export function MailMessageActions(props: Props): JSX.Element {
  return <MailActions key={props.recordId} {...props} />;
}
function ReplyAction({ source, onReply }: Pick<Props, 'source' | 'onReply'>) {
  return onReply ? (
    <IconButton variant="ghost" type="button" label="Reply" title="Reply" onClick={(e) => onReply(e.currentTarget)}>
      <Icon name="reply" size={16} />
    </IconButton>
  ) : (
    <IconButton
      variant="ghost"
      type="button"
      className="reader-placeholder"
      label="Reply"
      aria-disabled="true"
      title={source === 'apple-mail' ? APPLE_MAIL_COMPOSE_UNAVAILABLE : 'Reply is not offered here'}
    >
      <Icon name="reply" size={16} />
    </IconButton>
  );
}

function useMarkUnread({
  recordId,
  unavailable,
  onReadChoice,
}: Pick<Props, 'recordId' | 'unavailable' | 'onReadChoice'>) {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const active = useRef(false),
    epoch = useRef(0);
  useEffect(() => {
    ++epoch.current;
    setFailed(false);
    return () => {
      ++epoch.current;
    };
  }, [unavailable]);
  const unread = async () => {
    if (active.current || unavailable) return;
    active.current = true;
    const ticket = epoch.current;
    setPending(true);
    setFailed(false);
    const settle = onReadChoice?.(recordId);
    try {
      await brief().setRecordRead(recordId, false);
      if (typeof settle === 'function') settle(true);
    } catch {
      if (typeof settle === 'function') settle(false);
      if (ticket === epoch.current) setFailed(true);
    } finally {
      // MailActions is keyed by record. An availability change invalidates feedback,
      // but the outstanding save still owns the lock until it settles.
      active.current = false;
      setPending(false);
    }
  };

  return { pending, failed, unread };
}

function MailActions({
  timestamp,
  localDelete,
  recordId,
  source,
  unavailable = false,
  onReadChoice,
  onReply,
  shortcut = false,
}: Props): JSX.Element {
  const day = useReadDay();
  const deletion = useRecordDelete({ recordId, title: localDelete?.title });
  const canDelete = !!localDelete && !unavailable;
  const [open, setOpen] = useState(false),
    // Outlook's incremental star consent; Gmail uses shared Google account permissions.
    [allowing, setAllowing] = useState<{ retry: () => void } | null>(null);
  useEffect(() => setOpen(false), [unavailable]);
  const { pending, failed, unread } = useMarkUnread({ recordId, unavailable, onReadChoice });
  const items =
    source === 'gmail'
      ? ['Archive', 'Report spam', 'Delete', 'Snooze', 'Move to', 'Labels']
      : source === 'apple-mail'
        ? ['Archive', 'Mark as junk', 'Delete', 'Move to mailbox', 'Flag']
        : [];
  return (
    <>
      <div
        className="chat-message-actions mail-message-actions"
        role="group"
        aria-label="Message actions"
        data-menu-open={open || undefined}
        data-pending={pending || undefined}
        onClick={(e) => e.stopPropagation()}
      >
        <MessageStar
          iconSize={16}
          recordId={recordId}
          source={source}
          unavailable={unavailable}
          shortcut={shortcut}
          onAllow={source === 'outlook-mail' ? (_id, _source, retry) => setAllowing({ retry }) : undefined}
        />
        <ReplyAction source={source} onReply={onReply} />
        {hasReadStatus(timestamp, day) && (
          <IconButton
            variant="ghost"
            type="button"
            className="chat-message-actions__unread"
            label="Mark unread"
            title="Mark unread"
            disabled={pending || unavailable}
            onClick={() => void unread()}
          >
            <Icon name="mark_email_unread" size={16} />
          </IconButton>
        )}
        {(items.length > 0 || canDelete) && (
          <>
            <DropdownMenu open={open} onOpenChange={setOpen}>
              <DropdownMenuTrigger asChild>
                <IconButton
                  variant="ghost"
                  type="button"
                  ref={deletion.triggerRef}
                  data-testid="record-more"
                  label="Show more"
                  title="Show more"
                  disabled={pending}
                >
                  <Icon name="more_horiz" size={16} />
                </IconButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                onCloseAutoFocus={deletion.onMenuClose}
                align="end"
                collisionPadding={12}
                onClick={(e) => e.stopPropagation()}
              >
                {items.length > 0 && <p className="reader-placeholder-help">Future mail actions · Placeholders</p>}
                {items.map((item) => (
                  <DropdownMenuItem key={item} disabled title="Not available in Brief yet">
                    {item}
                  </DropdownMenuItem>
                ))}
                {canDelete && deletion.item}
              </DropdownMenuContent>
            </DropdownMenu>
            {canDelete && deletion.dialog}
          </>
        )}
      </div>
      {allowing && (
        <StarSyncGrantDialog
          recordId={recordId}
          provider={source === 'outlook-mail' ? 'Outlook' : 'Gmail'}
          onClose={() => setAllowing(null)}
          onGranted={() => {
            setAllowing(null);
            allowing.retry();
          }}
        />
      )}
      {pending && (
        <p role="status" className="chat-message-actions__feedback">
          Marking unread…
        </p>
      )}
      {failed && (
        <p role="alert" className="chat-message-actions__feedback">
          Could not mark this message unread.{' '}
          <Button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void unread();
            }}
          >
            Retry
          </Button>
        </p>
      )}
    </>
  );
}
export function MailComposePlaceholders(): JSX.Element {
  return (
    <div className="mail-compose-placeholder" role="group" aria-label="Future email actions">
      {['Reply', 'Reply all', 'Forward'].map((label) => (
        <Button
          key={label}
          type="button"
          className="reader-placeholder"
          aria-disabled="true"
          title="Email composition is not available yet"
        >
          {label}
        </Button>
      ))}
      <span className="reader-placeholder-help">Email composition is not available yet</span>
    </div>
  );
}
