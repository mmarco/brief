import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { IconButton } from '../ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { Icon } from '../ui/Icon';

export interface InboxAttentionActions {
  /** Done for now: a button on the row (`InboxDoneButton`), on Needs your attention rows only; never in More. */
  done?: (() => void) | undefined;
  mute(): void;
  muteUnavailableReason?: string | undefined;
}

/** The help text of the Done button (inbox-attention "Each Prioritized row has quick actions"). */
export const DONE_HELP = 'The conversation leaves the list and counts as done.';

/**
 * A row control's focus fallback: when an action removes the row while `hadFocus` says the control held the focus, the
 * focus goes to the row's list on the next tick, unless something (the page's own placement) has taken it by then. The
 * check runs in a layout cleanup, before the row leaves the document, so it can still read the focused element.
 */
function useListFocusOnRemoval(ref: RefObject<HTMLElement>, hadFocus: (control: HTMLElement) => boolean): void {
  const check = useRef(hadFocus);
  check.current = hadFocus;
  useLayoutEffect(() => {
    const control = ref.current;
    const list = control?.closest<HTMLOListElement>('ol');
    return () => {
      if (!control || !check.current(control)) return;
      window.setTimeout(() => {
        if (!control.isConnected && document.activeElement === document.body && list?.isConnected) list.focus();
      }, 0);
    };
  }, [ref]);
}

/**
 * Done for now on a waiting row's first line, before the date (add-inbox-priorities 6.2): a native button, so Enter and
 * Space activate it. It is a sibling of the record button, drawn over the line's `.inbox-row__done-slot` (inbox.css),
 * and never selects the row or changes read state. When Done removes the row while the button has focus, focus goes to
 * the row's list unless the page has already placed it.
 */
export function InboxDoneButton({ rowName, onDone }: { rowName: string; onDone(): void }): JSX.Element {
  const ref = useRef<HTMLButtonElement>(null);
  useListFocusOnRemoval(ref, (button) => document.activeElement === button);
  return (
    <IconButton
      ref={ref}
      size="small"
      className="inbox-row__done"
      data-testid="inbox-row-done"
      label={`Done for now: ${rowName}`}
      title={`Done for now · ${DONE_HELP}`}
      aria-description={DONE_HELP}
      onClick={onDone}
    >
      <Icon name="check" size={16} />
    </IconButton>
  );
}

/** The help text of a done row's control (add-inbox-priorities 6.4): it takes back the conversation's last Done. */
export const UNDO_DONE_HELP = 'The messages of the last Done wait again.';

/**
 * A done row's control, where a waiting row has its Done button (add-inbox-priorities 6.4, the mock's filled check):
 * it takes back the conversation's last Done. The page places the focus after the row leaves the done list.
 */
export function InboxUndoDoneButton({ rowName, onUndo }: { rowName: string; onUndo(): void }): JSX.Element {
  return (
    <IconButton
      size="small"
      className="inbox-row__done inbox-row__done--set"
      data-testid="inbox-row-undo-done"
      label={`Undo Done: ${rowName}`}
      title={`Undo Done · ${UNDO_DONE_HELP}`}
      aria-description={UNDO_DONE_HELP}
      onClick={onUndo}
    >
      <Icon name="check" size={16} />
    </IconButton>
  );
}

export function InboxQuickActions({
  rowName,
  contact,
  read,
  star,
  attention,
}: {
  rowName: string;
  contact?: (() => void) | undefined;
  read?: { unread: boolean; toggle(): void } | undefined;
  star?: ReactNode;
  attention?: InboxAttentionActions | undefined;
}): JSX.Element | null {
  const trigger = useRef<HTMLButtonElement>(null);
  const ownsFocus = useRef(false);
  // While the menu is open the row keeps its star and More in sight, also after the pointer leaves (inbox.css).
  const [menuOpen, setMenuOpen] = useState(false);
  // An attention or read action can remove the row while More or its menu holds the focus.
  useListFocusOnRemoval(trigger, () => ownsFocus.current);
  const hasActions = !!(contact || read || attention);
  if (!hasActions && !star) return null;

  return (
    <span className="inbox-row__actions" data-menu-open={menuOpen || undefined}>
      {star}
      {hasActions ? (
        <DropdownMenu
          modal={false}
          onOpenChange={(open) => {
            if (!open) return;
            ownsFocus.current = true;
            setMenuOpen(true);
          }}
        >
          <DropdownMenuTrigger asChild>
            <IconButton
              ref={trigger}
              size="small"
              className="inbox-row__more-trigger"
              data-testid="inbox-row-more"
              label={`More for ${rowName}`}
              title="More"
              onFocus={() => {
                ownsFocus.current = true;
              }}
              onBlur={() => {
                if (trigger.current?.getAttribute('aria-expanded') !== 'true') ownsFocus.current = false;
              }}
            >
              <Icon name="more_horiz" size={16} />
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            sideOffset={8}
            collisionPadding={8}
            aria-label={`More for ${rowName}`}
            className="inbox-row-menu"
            // The row shows More only while it is open, hovered or focused. Keep it shown until the menu has given
            // focus back to it (Escape, a chosen item); a hidden More cannot take focus.
            onCloseAutoFocus={() => {
              window.setTimeout(() => setMenuOpen(false), 0);
            }}
          >
            {contact ? (
              <DropdownMenuItem data-testid="inbox-quick-contact" onSelect={contact}>
                <Icon name="person" size={16} /> View Contact
              </DropdownMenuItem>
            ) : null}
            {read ? (
              <DropdownMenuItem data-testid="inbox-row-read" onSelect={read.toggle}>
                <Icon name={read.unread ? 'mark_email_read' : 'mark_email_unread'} size={16} />
                {read.unread ? 'Mark as read' : 'Mark as unread'}
              </DropdownMenuItem>
            ) : null}
            {attention ? (
              <>
                {contact || read ? <DropdownMenuSeparator /> : null}
                <DropdownMenuItem
                  data-testid="inbox-quick-mute"
                  aria-disabled={attention.muteUnavailableReason ? true : undefined}
                  aria-description={attention.muteUnavailableReason}
                  title={attention.muteUnavailableReason}
                  onSelect={(event) => {
                    if (attention.muteUnavailableReason) event.preventDefault();
                    else attention.mute();
                  }}
                >
                  <Icon name="notifications_off" size={16} /> Mute conversation
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </span>
  );
}
