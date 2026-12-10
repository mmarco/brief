/**
 * Inbox's Sort menu, last in the toolbar on All and Unread (harmonize-inbox-view-controls D4; inbox-filters "All and
 * Unread lists can be sorted"): the owned dropdown with Newest, Oldest and, on All only, Unread. Its trigger is an
 * icon button (refine-dock-citations-and-inbox-controls D4): its name and tooltip say the order the open list uses.
 * Each menu row leads with its order's icon (compact-inbox-density-and-controls D7). Brief keeps the choice in the profile (`useInboxChoice().sort`); a saved
 * Unread order reads Newest on Unread and stays saved for All. The stored keys do not change.
 */
import type { InboxSort } from '../../../../shared/web/inboxConversations';
import { IconButton } from '../ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { Icon } from '../ui/Icon';

/** The views that offer Sort; Threads, Starred, Drafts and Sent keep one order (newest first). */
export type InboxSortedView = 'all' | 'unread';

const SORT_LABELS: Record<InboxSort, string> = {
  newest: 'Newest',
  oldest: 'Oldest',
  unread: 'Unread',
};

const SORT_ICONS: Record<InboxSort, string> = {
  newest: 'arrow_downward',
  oldest: 'arrow_upward',
  unread: 'mark_email_unread',
};

/** The order a view's list reads under the saved order: Unread has no Unread order and reads newest first instead. */
export function inboxListSort(view: InboxSortedView, saved: InboxSort): InboxSort {
  return view === 'unread' && saved === 'unread' ? 'newest' : saved;
}

export function InboxSortMenu({
  view,
  sort,
  onChoose,
}: {
  view: InboxSortedView;
  /** The saved order. */
  sort: InboxSort;
  onChoose(sort: InboxSort): void;
}): JSX.Element {
  const current = inboxListSort(view, sort);
  const options: InboxSort[] = view === 'all' ? ['newest', 'oldest', 'unread'] : ['newest', 'oldest'];
  const label = SORT_LABELS[current];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          variant="ghost"
          size="compact"
          className="brief-inbox__sort-trigger"
          label={`Sort: ${label}`}
          title={`Sort: ${label}`}
          data-testid="inbox-sort"
        >
          <Icon name="swap_vert" size={18} />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" aria-label="Sort" className="inbox-menu inbox-menu--sort">
        <DropdownMenuRadioGroup
          value={current}
          onValueChange={(value) => {
            // On All, choosing even the displayed default records the user's preference. On Unread,
            // reselecting Newest preserves All's saved Unread order.
            const next = options.find((option) => option === value);
            if (next && (view === 'all' || next !== current)) onChoose(next);
          }}
        >
          {options.map((option) => (
            <DropdownMenuRadioItem key={option} value={option} className="inbox-menu__item">
              <Icon name={SORT_ICONS[option]} size={16} />
              <span className="inbox-menu__label">{SORT_LABELS[option]}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
