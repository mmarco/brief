import type { Meta, StoryObj } from '@storybook/react-vite';
import type { SlackPicker } from '../../../../shared/web/slack';
import { SlackPickerDialog } from './SlackPickerDialog';

const picker: SlackPicker = {
  rows: [
    {
      conversationId: 'fictional-design',
      kind: 'channel',
      name: 'design',
      starred: true,
      muted: false,
      archived: false,
      selected: true,
      suggested: true,
      sectionName: 'Starred',
      memberCount: 12,
      fromMe: 8,
      mentions: 3,
      score: 10,
    },
    {
      conversationId: 'fictional-project',
      kind: 'private',
      name: 'project-atlas',
      starred: false,
      muted: false,
      archived: false,
      selected: false,
      suggested: false,
      sectionName: null,
      memberCount: 5,
      fromMe: 2,
      mentions: 1,
      score: 5,
    },
    {
      conversationId: 'fictional-dm',
      kind: 'im',
      name: 'maya',
      starred: false,
      muted: false,
      archived: false,
      selected: true,
      suggested: true,
      sectionName: null,
      memberCount: 2,
      fromMe: 4,
      mentions: 0,
      score: 3,
    },
  ],
  catalog: { state: 'ready', readAt: Date.UTC(2026, 11, 4), failedAt: null },
  suggestions: { state: 'ready', readAt: Date.UTC(2026, 11, 4) },
  windowDays: 365,
};

const meta = {
  title: 'Components/Slack/Conversation picker',
  component: SlackPickerDialog,
  args: {
    accountId: 'fictional-slack',
    workspace: 'Fictional Studio',
    onClose: () => undefined,
    onSaved: () => undefined,
  },
  parameters: {
    productionOwner: 'src/renderer/src/components/slack/SlackPickerDialog.tsx',
    briefHandlers: { getSlackPicker: () => new Promise<never>(() => undefined) },
  },
} satisfies Meta<typeof SlackPickerDialog>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Loading: Story = {};
export const ChooseChannels: Story = {
  parameters: { briefHandlers: { getSlackPicker: () => picker, setSlackSelection: () => ({ status: 'ok' }) } },
};
