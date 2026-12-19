import type { Meta, StoryObj } from '@storybook/react-vite';
import { AccountBlock } from './AccountBlock';
import { AccountFileChoice } from './FileAnalysis';
import { Button } from '../ui/button';

const NOW = Date.UTC(2026, 11, 9, 12);

const meta = {
  title: 'Components/Settings/AccountBlock',
  component: AccountBlock,
  args: {
    title: 'alex@example.test',
    source: 'gmail',
    testId: 'account-alex',
    now: NOW,
    connection: { state: 'connected', checkedAt: NOW - 120_000, action: null },
    onConnectionAction: () => undefined,
    kind: { label: 'What alex@example.test is for', value: 'work', onChange: () => undefined },
    contentTo: '/content?scopeBrand=google&scopeAccount=alex',
    onDisconnect: () => undefined,
    apps: [
      {
        source: 'gmail',
        name: 'Gmail',
        kind: 'on',
        label: '5,424 messages',
        detail: 'Back to Dec 9, 2025 · checked 2 min ago',
      },
      { source: 'google-calendar', name: 'Calendar', kind: 'on', label: '881 events', detail: 'checked 2 min ago' },
      { source: 'google-contacts', name: 'Contacts', kind: 'on', label: '312 cards', detail: 'checked 2 min ago' },
      { source: 'google-drive', name: 'Drive', kind: 'on', label: '16,100 files', detail: 'checked 2 min ago' },
    ],
  },
  parameters: { productionOwner: 'src/renderer/src/components/settings/AccountBlock.tsx' },
} satisfies Meta<typeof AccountBlock>;
export default meta;
type Story = StoryObj<typeof meta>;

/** A connected Google account: the status line with the last check, and what Brief holds in each app. */
export const Connected: Story = {};
export const WithFileOptions: Story = {
  args: {
    fileOptions: (
      <AccountFileChoice
        source="gmail"
        accountId="work"
        status={{
          vendor: 'openai',
          policy: { vendor: 'openai', paused: false, model: 'gpt-4o-mini', allowance: 1000, excluded: [] },
          files: 8,
          pages: 12,
          completed: 8,
          used: 9,
          failed: 0,
          vision: true,
          semantic: true,
          downloading: false,
          available: true,
          suggested: 'gpt-4o-mini',
          message: '',
        }}
        onRefresh={async () => {}}
      />
    ),
  },
};

export const CheckingConnection: Story = {
  args: { connection: { state: 'checking', checkedAt: null, action: null } },
};

export const TemporarilyUnavailable: Story = {
  args: { connection: { state: 'temporarily-unavailable', checkedAt: null, action: null } },
};

/** Messages uses the same compact header as other one-service accounts. */
export const AppleMessages: Story = {
  args: {
    title: 'Messages on this Mac',
    source: 'imessage',
    kind: { label: 'What Messages on this Mac is for', value: 'personal', onChange: () => undefined },
    apps: [{ source: 'imessage', name: 'Messages', kind: 'on', label: '18,204 messages', detail: 'checked 2 min ago' }],
  },
};

/** The compact Google rows keep their count at the left and their last check at the right. */
export const GoogleCompactRows: Story = {
  args: {
    apps: [
      {
        source: 'gmail',
        name: 'Gmail',
        kind: 'on',
        label: '5,424 messages',
        detail: 'checked 2 min ago',
        compact: true,
      },
      {
        source: 'google-calendar',
        name: 'Calendar',
        kind: 'on',
        label: '881 events',
        detail: 'checked 2 min ago',
        compact: true,
      },
      {
        source: 'google-contacts',
        name: 'Contacts',
        kind: 'on',
        label: '312 cards',
        detail: 'checked 2 min ago',
        compact: true,
      },
      {
        source: 'google-drive',
        name: 'Drive',
        kind: 'on',
        label: '16,100 files',
        detail: 'checked 2 min ago',
        compact: true,
      },
    ],
  },
};

/** Gmail imports: the status line stays "Connected", and the Gmail row holds the count so far. */
export const Importing: Story = {
  args: {
    apps: [
      {
        source: 'gmail',
        name: 'Gmail',
        kind: 'busy',
        label: 'Importing',
        detail: '924 messages so far · back to Dec 9, 2025 · last batch 11 s ago',
        actions: (
          <Button type="button" variant="secondary" size="compact">
            Cancel
          </Button>
        ),
      },
      { source: 'google-calendar', name: 'Calendar', kind: 'on', label: '881 events', detail: 'checked 2 min ago' },
      { source: 'google-contacts', name: 'Contacts', kind: 'off', label: 'Counting…', detail: '' },
      { source: 'google-drive', name: 'Drive', kind: 'off', label: 'Counting…', detail: '' },
    ],
  },
};

/** Microsoft signed the browser session out: Sign in again is on the status line; the row says what Brief keeps. */
export const SignInNeeded: Story = {
  args: {
    title: 'sam@example.test',
    source: 'outlook-mail',
    connection: { state: 'sign-in-needed', checkedAt: NOW - 3 * 3_600_000, action: 'sign-in-again' },
    kind: { label: 'What sam@example.test is for', value: 'personal', onChange: () => undefined },
    apps: [
      {
        source: 'outlook-mail',
        name: 'Outlook Mail',
        kind: 'need',
        label: '5,424 messages kept',
        detail: 'Back to Dec 9, 2025 · checked 3 h ago',
      },
    ],
  },
};

/** A Slack workspace stopped because Brief needs an update: Check again is on the status line. */
export const StoppedNeedsUpdate: Story = {
  args: {
    title: 'Example workspace',
    source: 'slack',
    connection: { state: 'needs-update', checkedAt: NOW - 86_400_000, action: 'check-again' },
    kind: { label: 'What Example workspace is for', value: 'work', onChange: () => undefined },
    apps: [
      {
        source: 'slack',
        name: 'Conversations',
        kind: 'err',
        label: '12,480 messages kept',
        detail: 'Back to Dec 9, 2025 · checked 1 day ago',
      },
    ],
  },
};

/** A WhatsApp number disconnected with its data kept. */
export const Kept: Story = {
  args: {
    title: '+1 555 0100',
    source: 'whatsapp',
    connection: { state: 'kept', checkedAt: null, action: 'connect' },
    onDelete: () => undefined,
    kind: { label: 'What +1 555 0100 is for', value: 'both', onChange: () => undefined },
    apps: [
      {
        source: 'whatsapp',
        name: 'Chats',
        kind: 'off',
        label: '2,031 messages kept',
        detail: 'Back to Dec 9, 2025',
      },
    ],
  },
};

/** Slack and Obsidian use the same one-service header with their own identity. */
export const SlackWorkspace: Story = {
  args: {
    title: 'Northstar Studio',
    source: 'slack',
    kind: { label: 'What Northstar Studio is for', value: 'work', onChange: () => undefined },
    apps: [
      { source: 'slack', name: 'Conversations', kind: 'on', label: '12,480 messages', detail: 'checked 2 min ago' },
    ],
  },
};

export const ObsidianVault: Story = {
  args: {
    title: 'Studio Notes',
    source: 'obsidian',
    kind: { label: 'What Studio Notes is for', value: 'work', onChange: () => undefined },
    apps: [{ source: 'obsidian', name: 'Notes', kind: 'on', label: '238 notes', detail: 'checked 2 min ago' }],
  },
};

/**
 * Outlook could not give 2 conversations: the account stays "Connected", and the Outlook Mail row says what it imported
 * and what it set aside, with the need mark and "Show the 2", which opens their list.
 */
export const SetAside: Story = {
  args: {
    title: 'sam@example.test',
    source: 'outlook-mail',
    kind: { label: 'What sam@example.test is for', value: 'personal', onChange: () => undefined },
    apps: [
      {
        source: 'outlook-mail',
        name: 'Outlook Mail',
        kind: 'need',
        label: '5,424 messages imported. 2 conversations set aside.',
        detail: 'Back to Dec 9, 2025 · checked 2 min ago',
        setAside: {
          accountId: 'outlook-sam',
          counts: { thread: 2 },
          read: async () => [
            {
              kind: 'thread',
              reason: 'Outlook could not give 1 conversation',
              firstFailedAt: NOW - 3 * 86_400_000,
              nextTryAt: NOW + 2 * 3_600_000,
            },
            { kind: 'thread', reason: 'Outlook could not give 1 conversation', firstFailedAt: NOW, nextTryAt: null },
          ],
        },
      },
    ],
  },
};

export const RetryingConnection: Story = {
  args: {
    connection: { state: 'temporarily-unavailable', checkedAt: null, action: null },
    retryRow: {
      source: 'gmail',
      accountId: 'a',
      enabled: true,
      label: null,
      status: 'idle',
      lastAttemptAt: null,
      lastSuccessAt: null,
      nextEligibleAt: null,
      errorCode: null,
      filePending: 0,
      fileFailed: 0,
      projectionPending: 0,
      projectionFailed: 0,
      connection: {
        groupId: 'a',
        generation: '1',
        phase: 'waiting',
        verifiedAt: null,
        retryAt: Date.now() + 28000,
        access: 'pending',
      },
    },
  },
  parameters: { briefHandlers: { checkConnections: () => undefined } },
};
