/** The preview's records: mail, chats, notes and calendar entries, all made up. */
import type { InspectionItem, RowPerson } from '../../../shared/web/sourceInspection.js';
import type { InboxConversationRow } from '../../../shared/web/inboxConversations.js';
import type { ContactSummary } from '../../../shared/web/types.js';
import { ACCOUNTS, DAY, HOUR, MINUTE, NOW, PEOPLE } from './cast.js';

const who = (contact: ContactSummary, identity: string, extra: Partial<RowPerson> = {}): RowPerson => ({
  kind: 'person',
  name: contact.displayName,
  to: false,
  more: 0,
  contact: { id: contact.id, name: contact.displayName, verified: true, avatarUri: null },
  identity,
  ...extra,
});

const email = (handle: string): string => `${handle}@northwind.example`;

interface Seed {
  item: InspectionItem;
  /** The Inbox conversation the record belongs to; absent for records outside Inbox (notes, calendars). */
  conversation?: { id: string; messageCount: number; unreadCount: number; starred?: boolean; thread?: boolean };
}

function mail(
  id: string,
  from: ContactSummary,
  handle: string,
  title: string,
  preview: string,
  ago: number,
  opts: { unread?: boolean; messages?: number; starred?: boolean; context?: InspectionItem['context'] } = {},
): Seed {
  return {
    item: {
      id: `preview-gmail-${id}`,
      source: 'gmail',
      accountId: ACCOUNTS.gmail.id,
      title,
      preview,
      timestamp: NOW - ago,
      context: opts.context ?? 'work',
      from: from.displayName,
      unread: opts.unread ?? false,
      who: who(from, email(handle)),
    },
    conversation: {
      id: `thread-${id}`,
      messageCount: opts.messages ?? 1,
      unreadCount: opts.unread ? 1 : 0,
      ...(opts.starred !== undefined && { starred: opts.starred }),
    },
  };
}

function slack(
  id: string,
  from: ContactSummary,
  channel: string,
  preview: string,
  ago: number,
  opts: { unread?: number; thread?: boolean } = {},
): Seed {
  return {
    item: {
      id: `preview-slack-${id}`,
      source: 'slack',
      accountId: ACCOUNTS.slack.id,
      title: channel,
      preview,
      timestamp: NOW - ago,
      context: 'work',
      label: channel,
      thread: opts.thread ? 'reply' : null,
      unread: (opts.unread ?? 0) > 0,
      who: who(from, from.displayName.split(' ')[0]?.toLowerCase() ?? from.id),
    },
    conversation: {
      id: `channel-${id}`,
      messageCount: 6,
      unreadCount: opts.unread ?? 0,
      ...(opts.thread !== undefined && { thread: opts.thread }),
    },
  };
}

function imessage(
  id: string,
  from: ContactSummary,
  handle: string,
  preview: string,
  ago: number,
  opts: { unread?: number; outgoing?: boolean } = {},
): Seed {
  return {
    item: {
      id: `preview-imessage-${id}`,
      source: 'imessage',
      accountId: ACCOUNTS.imessage.id,
      title: null,
      preview,
      timestamp: NOW - ago,
      context: 'personal',
      label: from.displayName,
      direction: opts.outgoing ? 'outgoing' : 'incoming',
      unread: (opts.unread ?? 0) > 0,
      who: who(from, handle, { to: opts.outgoing ?? false }),
    },
    conversation: { id: `chat-${id}`, messageCount: 14, unreadCount: opts.unread ?? 0 },
  };
}

function note(source: 'apple-notes' | 'obsidian', id: string, title: string, preview: string, ago: number): Seed {
  return {
    item: {
      id: `preview-${source}-${id}`,
      source,
      accountId: source === 'obsidian' ? ACCOUNTS.obsidian.id : ACCOUNTS.appleNotes.id,
      title,
      preview,
      timestamp: NOW - ago,
      context: 'ambiguous',
    },
  };
}

function calendar(id: string, title: string, start: number, hours: number, label: string): Seed {
  return {
    item: {
      id: `preview-google-calendar-${id}`,
      source: 'google-calendar',
      accountId: ACCOUNTS.googleCalendar.id,
      title,
      preview: '',
      timestamp: start,
      context: 'work',
      label,
      when: {
        allDay: false,
        start,
        end: start + hours * HOUR,
        startDate: null,
        endDate: null,
        startZone: null,
        endZone: null,
      },
    },
  };
}

const SEEDS: Seed[] = [
  mail(
    'roadmap',
    PEOPLE.maya,
    'maya',
    'Q3 roadmap: final draft for review',
    'I folded in the feedback from Tuesday. The biggest change is moving Search ahead of Compose — can you take a look before Friday?',
    25 * MINUTE,
    { unread: true, messages: 4, starred: true },
  ),
  slack(
    'design',
    PEOPLE.priya,
    '#design-crit',
    'Posted the new Inbox row spacing — 12px between rows felt too airy on the 13" screen, trying 8px.',
    48 * MINUTE,
    { unread: 3, thread: true },
  ),
  imessage(
    'sam',
    PEOPLE.sam,
    '+1 555 0118',
    'Are we still on for Sunday? Mum is bringing the lemon cake 🍋',
    70 * MINUTE,
    {
      unread: 1,
    },
  ),
  mail(
    'hiring',
    PEOPLE.jonas,
    'jonas',
    'Re: Senior designer loop — schedule',
    'Thursday works for the panel. I moved the portfolio review to 2pm so Lena can join.',
    2 * HOUR,
    { unread: true, messages: 7 },
  ),
  imessage(
    'unknown',
    PEOPLE.unknown,
    '+1 555 0142',
    'Hi, this is the courier — I’m outside with your package.',
    3 * HOUR,
    {
      unread: 1,
    },
  ),
  slack('eng', PEOPLE.jonas, '#eng-platform', 'Deploy is green. Migration ran in 41s on staging.', 4 * HOUR),
  mail(
    'invoice',
    PEOPLE.billing,
    'billing',
    'Your October invoice is ready',
    'Invoice NW-20931 for $1,240.00 is available. Payment is due in 14 days.',
    5 * HOUR,
    { context: 'personal' },
  ),
  mail(
    'investor',
    PEOPLE.diego,
    'diego',
    'Lunch today + the deck',
    'Looking forward to lunch. If you can bring the updated metrics slide, even rough, that would help a lot.',
    7 * HOUR,
    { messages: 2, starred: true },
  ),
  imessage(
    'priya',
    PEOPLE.priya,
    '+1 555 0127',
    'Sent you the Figma link — the second frame is the one I like.',
    9 * HOUR,
    {
      outgoing: true,
    },
  ),
  slack(
    'random',
    PEOPLE.lena,
    '#random',
    'Who left the oat milk in the studio fridge? It has achieved sentience.',
    1 * DAY,
  ),
  mail(
    'research',
    PEOPLE.ruth,
    'ruth',
    'Interview notes: five knowledge workers',
    'Attached are the synthesis notes. Strongest theme: people want one place to see “what did we agree”.',
    2 * DAY,
    { messages: 3 },
  ),
  mail(
    'travel',
    PEOPLE.tom,
    'tom',
    'Flights for the offsite',
    'Booked everyone on the 08:40. Seats are together in rows 14–16.',
    3 * DAY,
    { context: 'ambiguous' },
  ),
  note(
    'apple-notes',
    'groceries',
    'Weekend list',
    'Lemons, sourdough, oat milk, candles for Sunday, batteries (AA).',
    6 * HOUR,
  ),
  note(
    'apple-notes',
    'ideas',
    'Ideas for the team retro',
    'Start: demo days. Stop: Friday deploys. Keep: async design crits.',
    3 * DAY,
  ),
  note(
    'obsidian',
    'inbox-principles',
    'Inbox principles',
    'One row, one person. Counts per message. Never mark read from surrounding context.',
    1 * DAY,
  ),
  note(
    'obsidian',
    'reading',
    'Reading notes — Calm Technology',
    'Technology should require the smallest possible amount of attention.',
    5 * DAY,
  ),
  calendar('review', 'Inbox redesign review', NOW + 2 * HOUR, 1, 'Work'),
  calendar('planning', 'Sprint planning', NOW + 2 * DAY, 1.5, 'Work'),
];

export const RECORDS: InspectionItem[] = SEEDS.map((s) => s.item);

export const INBOX_ROWS: InboxConversationRow[] = SEEDS.flatMap(({ item, conversation }) => {
  if (!conversation || item.accountId === null) return [];
  const source = item.source as InboxConversationRow['conversation']['source'];
  return [
    {
      key: `${source}:${item.accountId}:${conversation.id}`,
      conversation: { source, accountId: item.accountId, identity: { kind: 'native', id: conversation.id } },
      representative: item,
      targetId: item.id,
      targetUnread: item.unread ?? false,
      messageCount: conversation.messageCount,
      unreadCount: conversation.unreadCount,
      stars: conversation.starred ? ['brief'] : [],
      starred: conversation.starred ?? false,
      priorityGroup: null,
    },
  ];
});

export const HAS_THREAD_REPLY = new Set(
  SEEDS.flatMap(({ item, conversation }) => (conversation?.thread ? [item.id] : [])),
);
