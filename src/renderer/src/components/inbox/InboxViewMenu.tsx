import { useRef } from 'react';
import { useLocation } from 'react-router-dom';
import type { InboxView } from '../../../../shared/web/inboxConversations';
import { useNavigationNavigate } from '../../lib/navigationHistoryContext.js';
import { INBOX_LIST_VISIT, INBOX_VIEW_OPTIONS, inboxViewPath, type InboxViewOption } from '../../lib/inboxViews';
import type { InboxCountKey } from '../../lib/useInboxFilterCounts';
import { Button } from '../ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { Icon } from '../ui/Icon';
import type { SourcesMenuProps } from './CheckStatus';

/**
 * The option that names `view`: Drafts & Sent names both Drafts and Sent, and All names All with the Unread or Starred
 * filter on (move-unread-starred-to-filters).
 */
function optionOf(view: InboxView): InboxViewOption {
  return INBOX_VIEW_OPTIONS.find((option) => option.view === view || option.also === view) ?? INBOX_VIEW_OPTIONS[0]!;
}

export function InboxViewMenu({
  view,
  count,
  onNavigate,
  menuContainer,
  menuProps,
}: {
  view: InboxView;
  /** A view's count under the current source choice; null while it is pending or unavailable. */
  count(key: InboxCountKey): number | null;
  onNavigate?: () => void;
  menuContainer?: HTMLElement | null | undefined;
  menuProps?: SourcesMenuProps | undefined;
}): JSX.Element {
  const navigate = useNavigationNavigate('drilldown');
  const { search } = useLocation();
  const current = optionOf(view);
  // A chosen view moves focus to its list; only Escape or an outside press returns focus to the trigger.
  const chosen = useRef(false);
  return (
    <DropdownMenu modal={false} {...menuProps}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="compact"
          className="inbox-sources__option inbox-sources__views"
          aria-label={`Inbox views: ${current.label}`}
          data-testid="inbox-view"
        >
          <Icon name="list" size={16} />
          <span className="inbox-sources__label">Inbox views</span>
          <span className="brief-inbox__view-label">{current.label}</span>
          <Icon name="chevron_right" size={16} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        portalContainer={menuContainer}
        aria-label="View"
        className="inbox-menu inbox-menu--views"
        onCloseAutoFocus={(event) => {
          if (!chosen.current) return;
          chosen.current = false;
          event.preventDefault();
        }}
      >
        <DropdownMenuRadioGroup
          value={current.view}
          onValueChange={(value) => {
            const next = INBOX_VIEW_OPTIONS.find((option) => option.view === value);
            // The open view chosen again opens nothing new.
            if (!next || next.view === current.view) return;
            chosen.current = true;
            onNavigate?.();
            navigate(inboxViewPath(next.view, view, search), { state: INBOX_LIST_VISIT });
          }}
        >
          {INBOX_VIEW_OPTIONS.map((option) => {
            // None when there are none, and none while the count is pending or unavailable.
            const n = option.key ? count(option.key) : null;
            const text = n ? n.toLocaleString() : null;
            return (
              <DropdownMenuRadioItem
                key={option.view}
                value={option.view}
                className="inbox-menu__item"
                aria-label={
                  n && text ? `${option.label}, ${text} ${n === 1 ? option.unit[0] : option.unit[1]}` : option.label
                }
              >
                <span className="inbox-menu__label">{option.label}</span>
                {text ? (
                  <span className="inbox-menu__count" aria-hidden="true">
                    {text}
                  </span>
                ) : null}
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
