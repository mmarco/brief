import type { Meta, StoryObj } from '@storybook/react-vite';
import { TeamsReadAction } from './TeamsMessageActions';

// The message toolbar is the shared one (TeamsMessageEntry, unify-teams-shared-surfaces). This file keeps the Teams
// read action of a conversation header.
const meta = {
  title: 'Components/Chat/Teams message actions',
  component: TeamsReadAction,
  args: { account: 'preview-teams', conversation: 'preview-jonas', read: false, refresh: () => {} },
  parameters: { briefHandlers: { teamsAction: () => 'confirmed' } },
} satisfies Meta<typeof TeamsReadAction>;
export default meta;
type Story = StoryObj<typeof meta>;

export const MarkRead: Story = {};

export const MarkUnread: Story = { args: { read: true } };
