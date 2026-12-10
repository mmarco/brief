import type { Meta, StoryObj } from '@storybook/react-vite';
import { SetAsideSheet } from './SetAsideSheet';
import { setAsideRows } from '../../lib/sourceSetAside';

const NOW = Date.UTC(2026, 11, 9, 12);
const HOUR = 3_600_000;

const meta = {
  title: 'Components/Settings/SetAsideSheet',
  component: SetAsideSheet,
  args: {
    source: 'outlook-mail',
    appName: 'Outlook Mail',
    accountId: 'outlook-sam',
    counts: { thread: 2 },
    testId: 'set-aside',
    now: NOW,
    defaultOpen: true,
    read: async () =>
      setAsideRows([
        {
          kind: 'thread',
          reasonCode: 'outlook-mail-conversation-unavailable',
          firstFailedAt: NOW - 3 * 24 * HOUR,
          nextTryAt: NOW + 2 * HOUR,
        },
        {
          kind: 'thread',
          reasonCode: 'outlook-mail-conversation-unreadable',
          firstFailedAt: NOW - 20 * 60_000,
          nextTryAt: null,
        },
      ]),
  },
  parameters: { productionOwner: 'src/renderer/src/components/settings/SetAsideSheet.tsx' },
} satisfies Meta<typeof SetAsideSheet>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * 2 Outlook conversations: 1 that Brief tries again in 2 hours, and 1 that it does not try again. That 1 leaves the list
 * after 30 days.
 */
export const List: Story = {};

/** The action on the app row before the Sheet opens: "Show it" for 1 part. */
export const Closed: Story = { args: { defaultOpen: false, counts: { thread: 1 } } };

/** The Sheet reads the list. */
export const Loading: Story = { args: { read: () => new Promise(() => undefined) } };

/** The read failed: a plain sentence, no code. */
export const ReadFailed: Story = { args: { read: async () => Promise.reject(new Error('read failed')) } };

/** Nothing is left: the parts were read again since the counts came. */
export const Empty: Story = { args: { read: async () => [] } };
