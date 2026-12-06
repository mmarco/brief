import { useRef, useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { DEFAULT_INBOX_DATE_RANGE, type InboxDateRange } from '../../../../shared/web/inboxDateRange';
import type { InboxSort } from '../../../../shared/web/inboxConversations';
import type { InboxSourceChoice } from '../../../../shared/web/inboxConversations';
import { INBOX_ROWS, RECORDS } from '../../../preview/data/records';
import { ACCOUNTS } from '../../../preview/data/cast';
import { InboxBucketHeader } from './InboxBucketHeader';
import { InboxDateRangeFilter } from './InboxDateRangeFilter';
import { InboxFiltersRow } from './InboxFiltersRow';
import { InboxListHead, InboxListTitle } from './InboxListHead';
import { InboxPager } from './InboxPager';
import { InboxPriorityGroupHeader } from './InboxPriorityGroupHeader';
import { InboxQuickActions } from './InboxQuickActions';
import { InboxSortMenu } from './InboxSortMenu';
import { InboxSourceMenu, type InboxMenuAccount } from './InboxSourceMenu';
import { InboxViewMenu } from './InboxViewMenu';
import { InboxPeopleFilter, type InboxPeoplePick } from './InboxPeopleFilter';
import { InboxStar } from './InboxStar';
import { InboxSenderCard } from './InboxSenderCard';
import { InboxMarkAllRead } from './InboxMarkAllRead';
import { InboxOutboxList } from './InboxOutboxList';
import { InboxStarredMessages } from './InboxStarredMessages';
import { InboxThreadsView } from './InboxThreadsView';

const meta = { title: 'Components/Inbox/List Controls' } satisfies Meta;
export default meta;
type Story = StoryObj;

export const BucketHeader: Story = {
  render: () => {
    function Example(): JSX.Element {
      const [open, setOpen] = useState(true);
      return (
        <InboxBucketHeader
          title="Needs your attention"
          count="3 conversations"
          summary="3 conversations need attention"
          open={open}
          onToggle={() => setOpen(!open)}
        />
      );
    }
    return <Example />;
  },
};

export const DateRangeFilter: Story = {
  render: () => {
    function Example(): JSX.Element {
      const [range, setRange] = useState<InboxDateRange>(DEFAULT_INBOX_DATE_RANGE);
      return <InboxDateRangeFilter range={range} onChoose={setRange} />;
    }
    return <Example />;
  },
};

export const FiltersRow: Story = {
  render: () => {
    function Example(): JSX.Element {
      const [unread, setUnread] = useState(true);
      const [starred, setStarred] = useState(false);
      const [attachments, setAttachments] = useState(false);
      return (
        <InboxFiltersRow
          active={unread || starred || attachments}
          onClear={() => {
            setUnread(false);
            setStarred(false);
            setAttachments(false);
          }}
          unread={{ on: unread, onToggle: () => setUnread(!unread) }}
          starred={{ on: starred, onToggle: () => setStarred(!starred) }}
          attachments={{ on: attachments, onToggle: () => setAttachments(!attachments) }}
        />
      );
    }
    return <Example />;
  },
};

export const ListHeading: Story = {
  render: () => {
    function Example(): JSX.Element {
      const heading = useRef<HTMLHeadingElement>(null);
      return (
        <>
          <InboxListTitle view="unread" headingRef={heading} />
          <InboxListHead view="unread" mode="prioritized" choiceLabel="All sources" conversations={3} messages={8} />
        </>
      );
    }
    return <Example />;
  },
};

export const Pager: Story = {
  render: () => {
    function Example(): JSX.Element {
      const [index, setIndex] = useState(0);
      return (
        <InboxPager
          index={index}
          pageSize={25}
          rowCount={25}
          total={80}
          hasPrevious={index > 0}
          hasNext={index < 3}
          loading={false}
          label="Inbox conversations"
          noun="conversations"
          onPrevious={() => setIndex(Math.max(0, index - 1))}
          onNext={() => setIndex(index + 1)}
        />
      );
    }
    return <Example />;
  },
};

export const PriorityGroup: Story = {
  render: () => <InboxPriorityGroupHeader group={{ id: 'atlas-review', text: 'Review the Atlas plan', today: true }} />,
};

export const RowActions: Story = {
  render: () => {
    function Example(): JSX.Element {
      const [unread, setUnread] = useState(true);
      const [done, setDone] = useState(false);
      return (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span>Maya Chen · Atlas review</span>
          {done ? (
            <span>Done for now</span>
          ) : (
            <InboxQuickActions
              rowName="Maya Chen"
              read={{ unread, toggle: () => setUnread(!unread) }}
              attention={{ done: () => setDone(true), mute: () => setDone(true) }}
            />
          )}
        </div>
      );
    }
    return <Example />;
  },
};

export const SortMenu: Story = {
  render: () => {
    function Example(): JSX.Element {
      const [sort, setSort] = useState<InboxSort>('newest');
      return <InboxSortMenu view="all" sort={sort} onChoose={setSort} />;
    }
    return <Example />;
  },
};

const menuAccounts: InboxMenuAccount[] = [
  { source: 'gmail', accountId: ACCOUNTS.gmail.id, label: ACCOUNTS.gmail.label },
  { source: 'slack', accountId: ACCOUNTS.slack.id, label: ACCOUNTS.slack.label },
];

export const SourceMenu: Story = {
  render: () => {
    function Example(): JSX.Element {
      const [choice, setChoice] = useState<InboxSourceChoice>({ kind: 'all' });
      return (
        <InboxSourceMenu
          choice={choice}
          view="all"
          accounts={menuAccounts}
          count={() => 12}
          onChoose={setChoice}
          status={() => <span>Current</span>}
          providerStatus={() => ({ kind: 'on', label: 'Current' })}
          coverage={<p>Gmail and Slack are current.</p>}
          countsUnavailable={false}
        />
      );
    }
    return <Example />;
  },
};

export const ViewMenu: Story = { render: () => <InboxViewMenu view="all" count={() => 12} /> };

export const PeopleFilter: Story = {
  render: () => {
    function Example(): JSX.Element {
      const [pick, setPick] = useState<InboxPeoplePick>({ kind: 'everyone' });
      return (
        <InboxPeopleFilter
          favorites={pick.kind === 'favorites'}
          {...(pick.kind === 'contact' ? { contactId: pick.id } : {})}
          name={pick.kind === 'contact' ? pick.name : null}
          favoritesCount={3}
          onChoose={setPick}
        />
      );
    }
    return <Example />;
  },
};

export const StarControl: Story = {
  parameters: { briefHandlers: { setInboxStar: () => undefined } },
  render: () => <InboxStar conversation={INBOX_ROWS[0]!.conversation} origins={[]} starred={false} />,
};

export const SenderCard: Story = {
  render: () => (
    <div style={{ maxWidth: 380 }}>
      <InboxSenderCard
        source="gmail"
        place="Work · alex@northwind.example"
        contactName="Maya Chen"
        contact={{
          level: 'priorities',
          explicit: false,
          source: { kind: 'everyone' },
          inherited: { level: 'priorities', source: { kind: 'everyone' } },
        }}
        onSave={async () => {}}
        onReset={async () => {}}
      />
    </div>
  ),
};

export const SenderCardUnresolved: Story = {
  render: () => (
    <div style={{ maxWidth: 380 }}>
      <InboxSenderCard
        source="slack"
        place="Northwind · #atlas-review"
        contact={null}
        contactName={null}
        onSave={async () => {}}
        onReset={async () => {}}
      />
    </div>
  ),
};

export const MarkAllRead: Story = {
  parameters: {
    briefHandlers: {
      startInboxMarkAllRead: () => ({
        id: 'storybook-read',
        state: 'running',
        total: 12,
        processed: 3,
        skipped: 0,
        error: null,
      }),
      cancelInboxMarkAllRead: () => ({
        id: 'storybook-read',
        state: 'cancelled',
        total: 12,
        processed: 3,
        skipped: 0,
        error: null,
      }),
    },
  },
  render: () => <InboxMarkAllRead choice={{ kind: 'all' }} disabled={false} />,
};

export const DraftsAndSent: Story = {
  render: () => (
    <InboxOutboxList
      rows={[
        {
          id: 'draft:storybook',
          kind: 'local-draft',
          source: 'slack',
          accountId: ACCOUNTS.slack.id,
          recordId: null,
          draftId: 'storybook-draft',
          to: '#atlas-review',
          subject: null,
          excerpt: 'The review is ready for Thursday.',
          timestamp: Date.now() - 60_000,
          conversation: null,
        },
        {
          id: 'sent:storybook',
          kind: 'sent',
          source: 'gmail',
          accountId: ACCOUNTS.gmail.id,
          recordId: 'storybook-sent',
          draftId: null,
          to: 'Maya Chen',
          subject: 'Atlas review',
          excerpt: 'Here are the notes for our review.',
          timestamp: Date.now() - 3_600_000,
          conversation: INBOX_ROWS[0]!.conversation,
        },
      ]}
      selectedId={null}
      onOpen={() => {}}
    />
  ),
};

export const StarredMessages: Story = {
  parameters: {
    briefHandlers: {
      inboxStarredMessages: () => ({
        items: [
          {
            item: RECORDS[0]!,
            state: { recordId: RECORDS[0]!.id, starred: true, sync: 'local', failure: null, providerOrigin: null },
          },
        ],
        nextCursor: null,
      }),
    },
  },
  render: () => <InboxStarredMessages conversation={INBOX_ROWS[0]!.conversation} count={1} onOpen={() => {}} />,
};

export const MailThreadsExplanation: Story = {
  render: () => <InboxThreadsView choice={{ kind: 'group', group: 'email' }} onChoose={() => {}} onOpen={() => {}} />,
};
export const WhatsappThreadsExplanation: Story = {
  render: () => (
    <InboxThreadsView
      choice={{ kind: 'source', source: 'whatsapp', accountId: null }}
      onChoose={() => {}}
      onOpen={() => {}}
    />
  ),
};
