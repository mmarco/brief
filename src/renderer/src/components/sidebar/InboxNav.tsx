/**
 * Inbox in the sidebar (compact-inbox-density-and-controls D2; inbox-filters "Inbox views open from the toolbar",
 * docs/DESIGN.md "Navigation"). Inbox is one destination: choosing it opens All. The views open from the View selector
 * in the Inbox toolbar, so the sidebar has no disclosure and no view links. Inbox carries the unread count and the
 * current-place rule in every Inbox view.
 */
import { useLocation } from 'react-router-dom';
import { RootLink as Link } from '../NavigationLink.js';
import { Icon } from '../ui/Icon.js';
import { RailTip } from './RailTip';
import { railCount } from '../../lib/railCount';
import { useInboxChoice } from '../../lib/inboxChoice';
import { useInboxFilterCounts } from '../../lib/useInboxFilterCounts';
import {
  INBOX_COMPOSE_PATH,
  INBOX_LIST_VISIT,
  INBOX_UNREAD_UNIT,
  inboxViewOfPath,
  inboxViewPath,
} from '../../lib/inboxViews';
import '../../styles/sidebar-inbox.css';

function UnreadCount({ n, collapsed }: { n: number | null; collapsed: boolean }): JSX.Element | null {
  // None when there are none, and none while the count is pending or unavailable.
  if (!n) return null;
  const text = n.toLocaleString();
  return (
    <span className="sidebar__count" data-testid="sidebar-inbox-unread">
      {/* The rail's badge shortens a count above 999; the name read aloud keeps the full number. */}
      <span aria-hidden="true">{collapsed ? railCount(n) : text}</span>
      <span className="brief-visually-hidden">
        , {text} {n === 1 ? INBOX_UNREAD_UNIT[0] : INBOX_UNREAD_UNIT[1]}
      </span>
    </span>
  );
}

/** `collapsed`: the icon rail, where the entry's name shows as a tooltip. */
export function InboxNav({
  onNavigate,
  collapsed = false,
}: {
  onNavigate: () => void;
  collapsed?: boolean;
}): JSX.Element {
  const { choice, loaded } = useInboxChoice();
  const counts = useInboxFilterCounts();
  const { pathname, search } = useLocation();
  const view = inboxViewOfPath(pathname);
  const composing = pathname === INBOX_COMPOSE_PATH;
  // Until the saved choice has loaded the provider holds All sources: no number may show for a choice not yet known.
  const unread = loaded ? counts.sum(choice, 'unread') : null;
  const here = view !== null || composing;
  return (
    <div className="sidebar__inbox">
      <RailTip label="Inbox" show={collapsed}>
        <Link
          // All and Unread carry the People and Attachments filters between them; the other views drop them (D10).
          to={inboxViewPath('all', view, search)}
          state={INBOX_LIST_VISIT}
          className={`sidebar__link sidebar__inbox-link${here ? ' active' : ''}`}
          aria-current={here ? 'page' : undefined}
          onClick={onNavigate}
        >
          <Icon name="inbox" />
          <span className="sidebar__inbox-label">Inbox</span>
          <UnreadCount n={unread} collapsed={collapsed} />
        </Link>
      </RailTip>
    </div>
  );
}
